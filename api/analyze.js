import { runTask } from "./_core.mjs";
import { checkLimits, recordUsage, snapshot } from "./_limits.mjs";

/**
 * POST /api/analyze  ->  { task, payload }  ->  { data, searched, model }
 *
 * The only route the browser talks to. The API key lives here and is never
 * sent to the client; the client can only name a task from the shared
 * catalogue, so this is not a general-purpose Claude proxy.
 *
 * Limits live in _limits.mjs and are checked before anything reaches Claude.
 */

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
  const gate = checkLimits(clientIp(req));
  if (!gate.ok) {
    setBudgetHeaders(res);
    return res.status(gate.status).json({ error: gate.message });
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
    recordUsage(result.usage, result.model);
    setBudgetHeaders(res);
    // usage is charged above; it is not the browser's business.
    const { usage: _usage, ...safe } = result;
    return res.status(200).json(safe);
  } catch (err) {
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
    setBudgetHeaders(res);
    // Never echo the key or the raw upstream body back to the browser.
    return res.status(status).json({ error: publicMessage(err, status) });
  }
}

/** Lets you watch the day's spend from the browser's network tab. */
function setBudgetHeaders(res) {
  const s = snapshot();
  res.setHeader("X-Budget-Spent-Usd", String(s.spentUsd));
  res.setHeader("X-Budget-Limit-Usd", String(s.budgetUsdPerDay));
  res.setHeader("X-Requests-Today", `${s.requests}/${s.requestsPerDay}`);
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
