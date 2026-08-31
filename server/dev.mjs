/**
 * Local stand-in for the hosting platform's function runtime.
 *
 * `npm run dev` runs this next to Vite so the app has a working /api/analyze on
 * a laptop. In production the same handler in api/analyze.js is invoked by the
 * platform instead, and this file is not deployed.
 */
import http from "node:http";
import handler from "../api/analyze.js";

const PORT = Number(process.env.API_PORT || 8787);

/** Give the handler the `res.status().json()` shape the platform provides. */
function shim(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 1_000_000) reject(new Error("Body too large"));
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  shim(res);

  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/api/analyze") {
    return res.status(404).json({ error: "Not found" });
  }

  try {
    const raw = await readBody(req);
    req.body = raw ? JSON.parse(raw) : {};
  } catch {
    return res.status(400).json({ error: "Malformed JSON body." });
  }

  try {
    await handler(req, res);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: String(err?.message || err) });
  }
});

server.listen(PORT, () => {
  const configured = Boolean(process.env.ANTHROPIC_API_KEY);
  console.log(`  api      http://localhost:${PORT}/api/analyze`);
  console.log(
    configured
      ? "  key      ANTHROPIC_API_KEY is set"
      : "  key      ANTHROPIC_API_KEY is NOT set - add it to .env, or paste a key in the app"
  );
});
