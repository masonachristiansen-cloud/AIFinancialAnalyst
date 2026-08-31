/**
 * Spend and traffic limits for the shared key.
 *
 * Three ceilings, checked in order of how much they protect you:
 *
 *   1. a daily budget in dollars, charged from real token usage
 *   2. a daily request count
 *   3. a per-IP burst limit
 *
 * All three are held in memory, which means they are enforced PER RUNNING
 * INSTANCE. On a platform that scales to N instances your real ceiling is
 * roughly N times what you configured. That is a deliberate trade: it needs no
 * database and is honest about it, rather than pretending to be exact. The only
 * ceiling nothing can exceed is the spend limit you set on the key itself in
 * the Anthropic console — set that too. `createStore` is the seam to swap in
 * Redis or KV if you outgrow this.
 */

const WINDOW_MS = 60_000;

export const LIMITS = {
  perMinutePerIp: num(process.env.RATE_LIMIT_PER_MINUTE, 20),
  requestsPerDay: num(process.env.MAX_REQUESTS_PER_DAY, 500),
  budgetUsdPerDay: num(process.env.DAILY_BUDGET_USD, 5),
};

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * USD per million tokens. Server-side tool calls (web search) are billed on top
 * of these and are NOT counted here, so treat the running total as a floor on
 * what you have spent, never as a bill.
 */
const PRICING = {
  "claude-opus-5": { in: 5, out: 25 },
  "claude-opus-4-8": { in: 5, out: 25 },
  "claude-opus-4-7": { in: 5, out: 25 },
  "claude-opus-4-6": { in: 5, out: 25 },
  "claude-fable-5": { in: 10, out: 50 },
  "claude-sonnet-5": { in: 2, out: 10 },
  "claude-sonnet-4-6": { in: 3, out: 15 },
  "claude-haiku-4-5": { in: 1, out: 5 },
};

// Unknown or newer model ids fall back to the most expensive rate we know, so
// an unrecognised model over-counts rather than silently spending past the cap.
const FALLBACK_PRICE = { in: 10, out: 50 };

function priceFor(model) {
  const id = String(model || "");
  if (PRICING[id]) return PRICING[id];
  const prefix = Object.keys(PRICING).find((k) => id.startsWith(k));
  return prefix ? PRICING[prefix] : FALLBACK_PRICE;
}

/**
 * Dollar cost of one response. Cache writes cost more than plain input and
 * cache reads cost far less, but counting both at the full input rate keeps
 * this an over-estimate, which is the safe direction for a budget guard.
 */
export function costOf(usage, model) {
  if (!usage) return 0;
  const p = priceFor(model);
  const input =
    (usage.input_tokens || 0) +
    (usage.cache_creation_input_tokens || 0) +
    (usage.cache_read_input_tokens || 0);
  const output = usage.output_tokens || 0;
  return (input / 1e6) * p.in + (output / 1e6) * p.out;
}

/* ------------------------------------------------------------------
   State
------------------------------------------------------------------ */

function createStore() {
  return {
    ips: new Map(), // ip -> timestamps[]
    day: dayKey(),
    requests: 0,
    spentUsd: 0,
  };
}

const dayKey = () => new Date().toISOString().slice(0, 10); // UTC

let store = createStore();

/** Daily counters reset on the UTC date rolling over. */
function rollDay() {
  const today = dayKey();
  if (store.day !== today) {
    store.day = today;
    store.requests = 0;
    store.spentUsd = 0;
  }
}

/* ------------------------------------------------------------------
   Checks
------------------------------------------------------------------ */

/**
 * Called before a request reaches Claude.
 * Returns `{ ok: true }` or `{ ok: false, status, message }`.
 *
 * Every rejection is a 429, which the browser treats as recoverable: a visitor
 * who has entered their own key falls through to calling Anthropic directly
 * instead of simply being blocked.
 */
export function checkLimits(ip) {
  rollDay();

  if (LIMITS.budgetUsdPerDay > 0 && store.spentUsd >= LIMITS.budgetUsdPerDay) {
    return {
      ok: false,
      status: 429,
      message:
        "This site has reached its daily research budget. It resets at midnight UTC — or add your own API key in the app to keep going now.",
    };
  }

  if (LIMITS.requestsPerDay > 0 && store.requests >= LIMITS.requestsPerDay) {
    return {
      ok: false,
      status: 429,
      message:
        "This site has reached its daily request limit. It resets at midnight UTC — or add your own API key in the app to keep going now.",
    };
  }

  if (LIMITS.perMinutePerIp > 0) {
    const now = Date.now();
    const fresh = (store.ips.get(ip) || []).filter((t) => now - t < WINDOW_MS);
    if (fresh.length >= LIMITS.perMinutePerIp) {
      store.ips.set(ip, fresh);
      return {
        ok: false,
        status: 429,
        message: "Too many requests from here. Wait a minute, or add your own API key in the app.",
      };
    }
    fresh.push(now);
    store.ips.set(ip, fresh);

    // Opportunistic sweep so the map cannot grow without bound.
    if (store.ips.size > 5000) {
      for (const [k, v] of store.ips) {
        if (!v.some((t) => now - t < WINDOW_MS)) store.ips.delete(k);
      }
    }
  }

  store.requests += 1;
  return { ok: true };
}

/** Called after a response comes back, to charge it against the daily budget. */
export function recordUsage(usage, model) {
  rollDay();
  const cost = costOf(usage, model);
  store.spentUsd += cost;
  return cost;
}

/** What the response headers report, so the browser can see the ceiling. */
export function snapshot() {
  rollDay();
  return {
    day: store.day,
    requests: store.requests,
    requestsPerDay: LIMITS.requestsPerDay,
    spentUsd: Math.round(store.spentUsd * 10000) / 10000,
    budgetUsdPerDay: LIMITS.budgetUsdPerDay,
  };
}

/** Test seam. */
export function __reset() {
  store = createStore();
}
