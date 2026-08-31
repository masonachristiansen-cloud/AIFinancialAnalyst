import { runTask } from "./_core.mjs";

/**
 * POST /api/analyze  ->  { task, payload }  ->  { data, searched, model }
 *
 * The only route the browser talks to. The API key lives here and is never
 * sent to the client; the client can only name a task from the shared
 * catalogue, so this is not a general-purpose Claude proxy.
 */

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = Number(process.env.RATE_LIMIT_PER_MINUTE || 20);

// Per-instance, in-memory. Enough to stop a single browser hammering the key;
// see the README for what to use when the deployment scales past one instance.
const hits = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const fresh = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (fresh.length >= MAX_PER_WINDOW) {
    hits.set(ip, fresh);
    return true;
  }
  fresh.push(now);
  hits.set(ip, fresh);

  // Opportunistic sweep so the map cannot grow without bound.
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
    }
  }
  return false;
}

const clientIp = (req) =>
  String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
  req.socket?.remoteAddress ||
  "unknown";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Use POST." });
  }

  // This route never accepts a caller-supplied API key. A visitor using their
  // own key calls Anthropic directly from the browser instead, so their key is
  // never seen by this server or its logs.
  if (rateLimited(clientIp(req))) {
    return res
      .status(429)
      .json({ error: "This demo is rate limited. Wait a minute, or add your own API key in the app." });
  }

  const body = typeof req.body === "string" ? safeParse(req.body) : req.body;
  if (!body || typeof body !== "object") {
    return res.status(400).json({ error: "Send a JSON body." });
  }

  const { task, payload } = body;
  if (typeof task !== "string") {
    return res.status(400).json({ error: "A task name is required." });
  }

  try {
    const result = await runTask({ task, payload });
    return res.status(200).json(result);
  } catch (err) {
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
    // Never echo the key or the raw upstream body back to the browser.
    return res.status(status).json({ error: publicMessage(err, status) });
  }
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function publicMessage(err, status) {
  if (status === 401 || status === 403) return "The server's Anthropic API key was rejected.";
  if (status === 429) return "Anthropic is rate limiting this key. Try again shortly.";
  if (status === 503) return err.message;
  if (status >= 500) return "The analysis service is unavailable right now.";
  return String(err?.message || "The request could not be completed.").slice(0, 300);
}
