/**
 * Tolerant JSON recovery.
 *
 * Structured outputs make this unnecessary on the happy path, but both the
 * server and the browser fall back to prompt-instructed JSON when structured
 * outputs are not available, and a reply that ran out of tokens mid-object is
 * still worth rescuing.
 */

const tryParse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/** Close whatever brackets a truncated reply left open. */
function closeOpen(t) {
  let out = t.replace(/,\s*$/, "");
  const stack = [];
  let inStr = false;
  let esc = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") stack.pop();
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, "");
  while (stack.length) out += stack.pop();
  return out;
}

export function parseLooseJSON(raw) {
  let t = String(raw || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  const starts = [t.indexOf("{"), t.indexOf("[")].filter((i) => i >= 0);
  const st = starts.length ? Math.min(...starts) : -1;
  if (st > 0) t = t.slice(st);

  let v = tryParse(t);
  if (v !== undefined) return v;

  // Walk backwards from the end, repairing as we go, until something parses.
  let work = t;
  for (let i = 0; i < 60; i++) {
    v = tryParse(closeOpen(work));
    if (v !== undefined) return v;
    const cut = Math.max(work.lastIndexOf(","), work.lastIndexOf("}"), work.lastIndexOf("]"));
    if (cut <= 0) break;
    work = work.slice(0, cut);
  }
  throw new Error("The reply was cut off before its JSON finished and could not be repaired.");
}
