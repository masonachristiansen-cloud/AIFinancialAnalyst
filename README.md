# AI Financial Analyst

A personal investment dashboard. You enter what you hold; Claude identifies each
position, writes a strategist's read on the book as a whole, labels how every
holding has actually performed against the S&P 500, and recommends new names
shaped by your stated risk tolerance and time horizon — the "because you own
NVDA…" shelf, for a portfolio instead of a playlist.

Any portfolio can be handed to someone else as a link.

> **This is not investment advice.** It is a research and education tool built on
> a language model. Model output can be wrong, out of date, or confidently
> invented, and nothing here is personalised advice or a recommendation to buy or
> sell. Verify anything you would act on.

---

## Why the original file could not be a website

`reference/original-artifact.jsx` is the draft this was built from. It calls
`https://api.anthropic.com/v1/messages` **with no API key at all**:

```js
const res = await fetch("https://api.anthropic.com/v1/messages", {
  headers: { "anthropic-dangerous-direct-browser-access": "true" },
  // ...no Authorization, no x-api-key
});
```

That works in exactly one place: inside a Claude.ai artifact, where the sandbox
injects credentials for you. Put the same file on a web host and every request
comes back 401. The fix is not a bigger frontend — it is a backend, because a
website that calls Claude needs somewhere to keep a key that visitors cannot
read. Adding the key to the frontend instead would ship it to every visitor;
anyone could open devtools and spend your account.

So the shape of the answer is:

```
browser  ──POST /api/analyze──▶  serverless function  ──▶  Anthropic API
(no key)     { task, payload }    (holds ANTHROPIC_API_KEY)
```

---

## How it is put together

| Path | What it is |
|---|---|
| `src/App.jsx` | The whole UI. Ported from the draft, with its network layer replaced. |
| `src/lib/claude.js` | Client transport. Talks to `/api/analyze`; falls back to a visitor-supplied key. |
| `src/lib/store.js` | Persistence and share links. |
| `shared/tasks.js` | **Every prompt and response schema**, shared by browser and server. |
| `api/analyze.js` | The only HTTP route. Rate limiting, validation, error shaping. |
| `api/_core.mjs` | Builds and sends the Anthropic request. |
| `server/dev.mjs` | Runs `api/analyze.js` locally so `npm run dev` works end to end. |
| `test/smoke.mjs` | Browser test covering load, tabs, editing, persistence and sharing. |

### The endpoint is not an open Claude proxy

`/api/analyze` accepts a **task name**, not a prompt:

```json
{ "task": "suggestions", "payload": { "holdings": ["NVDA"], "risk": "aggressive" } }
```

The prompt is built server-side from `shared/tasks.js`, and every payload is
validated first — tickers must match `^[A-Z][A-Z.-]{0,9}$`, risk and horizon must
be known values, lists are capped. There is no request shape that gets arbitrary
text to the model, so a public deployment cannot be turned into someone's free
Claude account.

Text the model produced in one call and that gets quoted into the next (a short
note feeding the deeper note) is stripped and length-capped on the way in, so
model output cannot restructure a later prompt.

### Structured outputs instead of JSON repair

The draft asked for JSON in prose and then hand-repaired truncated replies. This
version uses structured outputs, so the schema is enforced by the API:

```js
output_config: { format: { type: "json_schema", schema: task.schema }, effort: task.effort }
```

The tolerant parser survives in `shared/json.js` as a fallback, because
`api/_core.mjs` degrades rather than fails: if structured outputs are rejected it
retries with prompt-instructed JSON, and if the web search tool is rejected it
retries without it — marking the result as *from memory* so the UI can say the
research is not live rather than quietly presenting stale figures as current.

Requests use `claude-opus-5` with adaptive thinking, per-task `effort` (a ticker
lookup runs at `low`, a full research note at `high`), and refusal fallbacks.

---

## Running it locally

```bash
npm install
cp .env.example .env        # then put your key in it
npm run dev                 # http://localhost:5173
```

Get a key at [console.anthropic.com](https://console.anthropic.com/settings/keys).
`.env` is gitignored — do not commit it.

`npm run dev` starts two processes: Vite on 5173, and the API on 8787 with
requests to `/api` proxied across. `npm run preview` serves the production build
with the same proxy.

Without a key the app still loads and tells you exactly what is missing. That is
the state the smoke test asserts:

```bash
npm i -D playwright && npx playwright install chromium
npm run build && npm run preview   # terminal 1
npm run dev:api                    # terminal 2
npm run test:smoke                 # terminal 3
```

---

## Deploying it so other people can use it

### Vercel — recommended

`api/analyze.js` is already in the layout Vercel expects, and `vercel.json` sets
the function timeout high enough for a research call with web search.

```bash
npm i -g vercel
vercel                                    # link the project
vercel env add ANTHROPIC_API_KEY          # paste the key; choose all environments
vercel --prod
```

You get a URL anyone can open. The key stays in Vercel's environment and never
reaches the browser.

### Netlify or Cloudflare

Both work with a small adapter, because only the HTTP wrapper is
platform-specific — `api/_core.mjs` is plain Node.

- **Netlify** — move `api/analyze.js` to `netlify/functions/analyze.js` and
  re-export it in the Netlify handler signature, or add
  `@netlify/functions`. Set `ANTHROPIC_API_KEY` under Site settings → Environment
  variables, and redirect `/api/analyze` to the function in `netlify.toml`.
- **Cloudflare Pages** — put it at `functions/api/analyze.js` using the
  `onRequestPost({ request, env })` signature and read `env.ANTHROPIC_API_KEY`.

### GitHub Pages (static, bring your own key)

Pages has no backend, so there is nothing to hold a key. The app handles this: it
tries `/api/analyze`, sees there is no backend, and falls back to calling
Anthropic directly with a key the visitor enters under **Use your key**.

A visitor's key is never sent to this project's own server — `/api/analyze`
accepts no caller-supplied credential at all. It is held in their browser and
goes only to Anthropic, so it cannot appear in the deployment's logs.

```bash
npm run build          # then publish dist/
```

Fine for a demo or for yourself. Not fine as a link you send to a
non-technical friend, since they would need their own API key to see anything.

---

## What it costs, and protecting the key

Every page load fires three calls (identify holdings, portfolio read,
suggestions) plus one batched returns lookup; opening a card fires one more. Each
uses web search. On a public link this adds up, and the bill is yours.

Before sharing widely:

- **Set a spend limit** on the key in the Anthropic console. This is the only
  hard backstop.
- **Use a key scoped to this project**, so you can revoke it without touching
  anything else.
- **Tune the rate limit.** `RATE_LIMIT_PER_MINUTE` (default 20) is enforced per
  IP in `api/analyze.js`. It is in-memory, so it is per instance — on a
  deployment that scales to several instances, move the counter to Upstash Redis
  or Vercel KV. A visitor who hits it and has entered their own key falls
  through to calling Anthropic directly, so they are not simply blocked.
- **Consider lowering `effort`** in `shared/tasks.js` per task, or setting
  `ANTHROPIC_MODEL=claude-sonnet-5`, if cost matters more than depth.

## Sharing a portfolio

**Share this portfolio** copies a link with the holdings and profile encoded in
the fragment:

```
https://your-site.app/#p=eyJoIjpbIk5WREEiLCJBQVBMIl0sInIiOiJiYWxhbmNlZCJ9
```

The fragment never leaves the recipient's browser — it is not sent to the server
in an HTTP request — so a shared portfolio is not logged by the host. Opening one
shows it without overwriting whatever the visitor already had; **Keep as mine**
is what adopts it. Everything a link contains is re-validated on arrival.

There is no account system and no database. That is the point: the link is the
portfolio.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Required for the server to run analysis. |
| `ANTHROPIC_MODEL` | `claude-opus-5` | Model used for every task. |
| `RATE_LIMIT_PER_MINUTE` | `20` | Per-IP requests against the shared key. |
| `API_PORT` | `8787` | Local dev API port. |
