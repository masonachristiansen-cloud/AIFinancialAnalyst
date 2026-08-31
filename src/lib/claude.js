import { getTask, SYSTEM } from "../../shared/tasks.js";
import { parseLooseJSON } from "../../shared/json.js";

/**
 * How the browser reaches Claude.
 *
 * Two transports, because the same build has to work in two very different
 * places:
 *
 *   server  - POST /api/analyze. The key lives on the server and never reaches
 *             the browser. This is the mode a shared, public deployment uses.
 *   direct  - the browser calls api.anthropic.com with a key the visitor typed
 *             in themselves. Needed when the site is hosted somewhere with no
 *             backend at all (GitHub Pages), and as an escape hatch when the
 *             deployment's own key is exhausted.
 *
 * Direct mode never sends anyone else's key anywhere: the key is the visitor's,
 * it is held in their own browser, and it goes only to Anthropic.
 */

const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_ROUTE = "/api/analyze";

// Builds for a host with no backend (GitHub Pages) set VITE_STATIC_ONLY, so the
// app goes straight to the visitor's own key instead of spending a round trip
// discovering that /api/analyze is a 404 page on every single call.
export const STATIC_ONLY = import.meta.env?.VITE_STATIC_ONLY === "1";
const MODEL = "claude-opus-5";
const WEB_SEARCH = { type: "web_search_20260209", name: "web_search", max_uses: 4 };

let settings = { userKey: "", preferDirect: false };
let serverAvailable = null; // null = not yet known

export function configure(next) {
  settings = { ...settings, ...next };
  if ("userKey" in next) serverAvailable = null; // re-probe after a key change
}

/* ---------------- diagnostics ---------------- */

let listener = null;
export const onDiag = (fn) => {
  listener = fn;
};
const logDiag = (e) => {
  if (listener) listener({ ...e, at: new Date() });
};

/* ---------------- server transport ---------------- */

class TransportError extends Error {
  constructor(message, { status, retryable = false } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

async function viaServer(task, payload, signal) {
  // A visitor's own key is deliberately NOT sent here. It is only ever used by
  // the direct transport, so it travels to Anthropic and nowhere else.
  const headers = { "Content-Type": "application/json" };

  let res;
  try {
    res = await fetch(API_ROUTE, {
      method: "POST",
      headers,
      body: JSON.stringify({ task, payload }),
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new TransportError("The request never left the browser.", { retryable: true });
  }

  // A static host answers /api/analyze with its 404 page, not JSON.
  const type = res.headers.get("content-type") || "";
  if (res.status === 404 || !type.includes("application/json")) {
    throw new TransportError("No analysis backend is deployed at /api/analyze.", {
      status: 404,
      retryable: true,
    });
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 503 (no key on the server) and 429 (its key is rate limited) are both
    // rescuable by a visitor who brought their own key.
    throw new TransportError(body.error || `The server returned ${res.status}.`, {
      status: res.status,
      retryable: res.status === 503 || res.status === 429,
    });
  }
  return body;
}

/* ---------------- direct transport ---------------- */

function schemaHint(schema) {
  return `Reply with a single JSON object matching this schema, and nothing else:
${JSON.stringify(schema)}`;
}

async function rawDirect(task, prompt, { structured, search }, signal) {
  const body = {
    model: MODEL,
    max_tokens: task.maxTokens,
    system: SYSTEM,
    messages: [
      { role: "user", content: structured ? prompt : `${prompt}\n\n${schemaHint(task.schema)}` },
    ],
    output_config: { effort: task.effort },
  };
  if (structured) body.output_config.format = { type: "json_schema", schema: task.schema };
  if (search) body.tools = [WEB_SEARCH];

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": settings.userKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
    signal,
  });

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new TransportError(`Anthropic replied with non-JSON (${res.status}).`);
  }
  if (!res.ok || data.error) {
    throw new TransportError(data?.error?.message || `Anthropic rejected the request (${res.status}).`, {
      status: res.status,
    });
  }
  if (data.stop_reason === "refusal") {
    throw new TransportError("The model declined this request.");
  }

  const out = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");

  return parseLooseJSON(out);
}

async function viaDirect(name, payload, signal) {
  if (!settings.userKey) {
    throw new TransportError("Add your own Anthropic API key to run analysis from this browser.", {
      status: 503,
    });
  }

  const task = getTask(name);
  const prompt = task.build(payload || {});

  // Same degradation ladder as the server: drop structured outputs, then the
  // web search tool, rather than failing outright.
  const rungs = [
    { structured: true, search: task.search },
    { structured: false, search: task.search },
    { structured: false, search: false },
  ].filter((r, i, all) => all.findIndex((o) => o.structured === r.structured && o.search === r.search) === i);

  let lastError;
  for (const rung of rungs) {
    try {
      const data = await rawDirect(task, prompt, rung, signal);
      return { data, searched: rung.search };
    } catch (err) {
      if (err.name === "AbortError") throw err;
      lastError = err;
      if (err.status === 401 || err.status === 403) throw err;
    }
  }
  throw lastError;
}

/* ---------------- public API ---------------- */

/**
 * Run a named task and return `{ data, searched }`.
 *
 * `searched` is false when the answer came from the model's memory rather than
 * a live web search, which the UI surfaces rather than hides.
 */
export async function run(name, payload = {}, { timeoutMs = 120000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const direct = STATIC_ONLY || (settings.preferDirect && settings.userKey);

    if (!direct && serverAvailable !== false) {
      try {
        const out = await viaServer(name, payload, ctrl.signal);
        serverAvailable = true;
        logDiag({ ok: true, stage: "server", message: `${name} - ${out.searched ? "live" : "from memory"}` });
        return out;
      } catch (err) {
        if (err.name === "AbortError") throw timeoutError(timeoutMs);
        if (!err.retryable) {
          logDiag({ ok: false, stage: "server", message: err.message });
          throw err;
        }
        if (!settings.userKey) {
          // Recoverable, but only by a key we do not have. Say what would fix
          // it rather than reporting the bare transport failure.
          serverAvailable = err.status === 404 ? false : serverAvailable;
          logDiag({ ok: false, stage: "server", message: err.message });
          throw new TransportError(`${err.message} Add your own Anthropic API key to run the analysis from this browser.`, {
            status: err.status,
          });
        }
        // The backend cannot serve this, but the visitor has their own key.
        serverAvailable = false;
        logDiag({ ok: false, stage: "server", message: `${err.message} Falling back to your own key.` });
      }
    }

    const out = await viaDirect(name, payload, ctrl.signal);
    logDiag({ ok: true, stage: "direct", message: `${name} - ${out.searched ? "live" : "from memory"}` });
    return out;
  } catch (err) {
    if (err.name === "AbortError") throw timeoutError(timeoutMs);
    logDiag({ ok: false, stage: "direct", message: err.message });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function timeoutError(ms) {
  return new TransportError(`Timed out after ${Math.round(ms / 1000)}s.`);
}

/** A cheap round trip used by the diagnostics panel. */
export async function testConnection() {
  const out = await run("profile", { holdings: ["AAPL"] }, { timeoutMs: 45000 });
  return out.searched;
}
