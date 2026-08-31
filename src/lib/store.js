/**
 * What persists between visits, and what travels in a link.
 *
 * A portfolio is small enough to live entirely in the URL, which is what makes
 * the site shareable without any account system or database: the link *is* the
 * portfolio. localStorage then keeps your own book around between visits.
 */

const STATE_KEY = "afa.portfolio.v1";
const SETTINGS_KEY = "afa.settings.v1";

export const SEED = ["NVDA", "AAPL", "MSFT", "JPM", "COST", "VOO"];

export const DEFAULT_STATE = { holdings: SEED, risk: "balanced", horizon: "long" };

const TICKER = /^[A-Z][A-Z.-]{0,9}$/;
const RISKS = new Set(["conservative", "balanced", "aggressive"]);
const HORIZONS = new Set(["short", "medium", "long"]);

/* ---------------- base64url for arbitrary UTF-8 ---------------- */

function encode(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decode(s) {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * A shared link is untrusted input, so nothing is taken on faith: unknown
 * tickers, oversized lists and unrecognised profile values are dropped rather
 * than passed on to the model.
 */
function clean(raw) {
  const holdings = [
    ...new Set(
      (Array.isArray(raw?.h) ? raw.h : raw?.holdings || [])
        .map((t) => String(t || "").trim().toUpperCase())
        .filter((t) => TICKER.test(t))
    ),
  ].slice(0, 40);

  const risk = RISKS.has(raw?.r) ? raw.r : RISKS.has(raw?.risk) ? raw.risk : DEFAULT_STATE.risk;
  const horizon = HORIZONS.has(raw?.z)
    ? raw.z
    : HORIZONS.has(raw?.horizon)
      ? raw.horizon
      : DEFAULT_STATE.horizon;

  return holdings.length ? { holdings, risk, horizon } : null;
}

/* ---------------- reading ---------------- */

function fromHash() {
  const m = /[#&]p=([A-Za-z0-9_-]+)/.exec(window.location.hash || "");
  if (!m) return null;
  try {
    return clean(decode(m[1]));
  } catch {
    return null;
  }
}

function fromStorage(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null; // private mode, or storage disabled
  }
}

/**
 * A link beats stored state, so opening someone's shared portfolio shows theirs
 * rather than silently substituting your own.
 */
export function loadState() {
  const shared = fromHash();
  if (shared) return { ...shared, shared: true };

  const saved = clean(fromStorage(STATE_KEY));
  if (saved) return { ...saved, shared: false };

  return { ...DEFAULT_STATE, shared: false };
}

export function saveState({ holdings, risk, horizon }) {
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify({ holdings, risk, horizon }));
  } catch {
    /* storage unavailable - the app still works, it just will not remember */
  }
}

/* ---------------- sharing ---------------- */

export function shareLink({ holdings, risk, horizon }) {
  const { origin, pathname, search } = window.location;
  return `${origin}${pathname}${search}#p=${encode({ h: holdings, r: risk, z: horizon })}`;
}

export async function copyShareLink(state) {
  const url = shareLink(state);
  try {
    await navigator.clipboard.writeText(url);
    return { ok: true, url };
  } catch {
    return { ok: false, url }; // clipboard blocked - the caller shows the URL
  }
}

/** Drop the shared portfolio out of the address bar once it has been adopted. */
export function clearHash() {
  if (window.location.hash) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
}

/* ---------------- settings ---------------- */

export function loadSettings() {
  const s = fromStorage(SETTINGS_KEY) || {};
  return { userKey: typeof s.userKey === "string" ? s.userKey : "", preferDirect: Boolean(s.preferDirect) };
}

export function saveSettings(settings) {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* nothing to do */
  }
}
