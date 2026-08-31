import Anthropic from "@anthropic-ai/sdk";
import { getTask, SYSTEM } from "../shared/tasks.js";
import { parseLooseJSON } from "../shared/json.js";

export const MODEL = process.env.ANTHROPIC_MODEL || "claude-opus-5";

/**
 * Feature degradation.
 *
 * The request we want uses structured outputs, the server-side web search tool
 * and refusal fallbacks together. If the account or model rejects one of those
 * combinations we do not want to relearn that on every request, so a 400 that
 * names a feature disables it for the life of the process and the ladder
 * continues one rung down.
 */
const supports = { structured: true, fallbacks: true };

const WEB_SEARCH = { type: "web_search_20260209", name: "web_search", max_uses: 4 };

/* ------------------------------------------------------------------
   The call
------------------------------------------------------------------ */

const textOf = (message) =>
  (message.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");

function schemaHint(schema) {
  return `Reply with a single JSON object matching this schema, and nothing else:
${JSON.stringify(schema)}`;
}

/**
 * One attempt at one rung of the ladder.
 * `structured` and `search` say which features this attempt is allowed to use.
 */
async function attempt(client, task, prompt, { structured, search }) {
  const body = {
    model: MODEL,
    max_tokens: task.maxTokens,
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: structured ? prompt : `${prompt}\n\n${schemaHint(task.schema)}`,
      },
    ],
    output_config: { effort: task.effort },
  };

  if (structured) body.output_config.format = { type: "json_schema", schema: task.schema };
  if (search) body.tools = [WEB_SEARCH];

  let message;
  if (supports.fallbacks) {
    // A refusal on one model is re-run on another inside the same call.
    message = await client.beta.messages.create({
      ...body,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
  } else {
    message = await client.messages.create(body);
  }

  if (message.stop_reason === "refusal") {
    const why = message.stop_details?.explanation || "no explanation given";
    throw new Error(`The model declined this request (${why}).`);
  }

  // parsed_output is only present on the structured path, and can be null if
  // the model still failed to satisfy the schema.
  const data = structured && message.parsed_output ? message.parsed_output : parseLooseJSON(textOf(message));

  return { data, model: message.model, usage: message.usage };
}

/** Does this error mean "that feature is not available", rather than "bad input"? */
function unsupported(err, needle) {
  if (err?.status !== 400) return false;
  const msg = String(err?.message || "").toLowerCase();
  return msg.includes(needle);
}

/**
 * Run a named task.
 *
 * Returns `{ data, searched, model }`. `searched` is false when the answer came
 * from model memory rather than the live web, which the UI surfaces so nobody
 * mistakes a recalled figure for a current one.
 */
export async function runTask({ task: name, payload = {}, apiKey }) {
  // Validate the request before looking at credentials, so a bad task name
  // reads as a bad request rather than as a misconfigured server.
  let task;
  let prompt;
  try {
    task = getTask(name);
    prompt = task.build(payload || {});
  } catch (e) {
    e.status = 400;
    throw e;
  }

  const key = apiKey || process.env.ANTHROPIC_API_KEY;
  if (!key) {
    const err = new Error(
      "No Anthropic API key is configured. Set ANTHROPIC_API_KEY on the server, or add your own key in the app."
    );
    err.status = 503;
    throw err;
  }

  const client = new Anthropic({ apiKey: key, maxRetries: 2 });

  // Every distinct rung, best first, with duplicates removed.
  const rungs = [];
  for (const rung of [
    { structured: supports.structured, search: task.search },
    { structured: false, search: task.search },
    { structured: false, search: false },
  ]) {
    if (!rungs.some((r) => r.structured === rung.structured && r.search === rung.search)) {
      rungs.push(rung);
    }
  }

  let lastError;
  for (const rung of rungs) {
    try {
      const out = await attempt(client, task, prompt, rung);
      return { ...out, searched: rung.search };
    } catch (err) {
      lastError = err;

      // A key problem is final - no rung below will fix it.
      if (err?.status === 401 || err?.status === 403) throw err;

      // A feature this account or model does not have: disable and drop down.
      if (rung.structured && (unsupported(err, "output_config") || unsupported(err, "json_schema"))) {
        supports.structured = false;
        continue;
      }
      if (supports.fallbacks && unsupported(err, "fallback")) {
        supports.fallbacks = false;
        continue;
      }
      if (rung.search && unsupported(err, "web_search")) continue;

      // Any other 400 is our own malformed request; lower rungs send the same
      // body minus a feature, so they would fail identically.
      if (err?.status === 400) throw err;
    }
  }

  throw lastError || new Error("Every attempt to reach the model failed.");
}
