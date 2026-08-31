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
| `api/_limits.mjs` | Daily budget, daily request cap, per-IP burst limit. |
| `server/dev.mjs` | Runs `api/analyze.js` locally so `npm run dev` works end to end. |
| `test/smoke.mjs` | Browser test covering load, tabs, editing, persistence and sharing. |
| `test/limits.mjs` | Unit tests for the pricing maths and every ceiling. |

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
npm run test:limits                # unit tests, no deps, no network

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

### GitHub Pages — free, but visitors bring their own key

Pages serves static files. There is no server, so there is nowhere to keep an
API key, and no way to spend money on a visitor's behalf. `.github/workflows/pages.yml`
builds for this mode: it sets `VITE_STATIC_ONLY=1`, so the app skips the backend
entirely and asks each visitor for their own key on first load. That key stays in
their browser and goes only to Anthropic.

One-time setup: **Settings → Pages → Build and deployment → Source: GitHub
Actions**. Then every push to `main` publishes to
`https://<user>.github.io/<repo>/`.

```bash
npm run build:pages   # to reproduce the Pages build locally
```

**This costs you nothing to run** — that is the strongest limit there is. The
trade is that anyone you send the link to needs their own Anthropic key, so it
suits you, other developers, and a portfolio piece; it does not suit a
non-technical friend.

---

## What it costs, and the limits that cap it

A page load fires four Claude calls (identify holdings, portfolio read,
suggestions, batched returns); opening a card fires one more. Each may run a web
search. On `claude-opus-5` a call of roughly 2k in / 1.5k out costs about
**$0.05**, so a page load is around **$0.20** plus search fees — meaning the
default $5 daily budget is roughly 25 page loads.

Three ceilings are enforced in `api/_limits.mjs` before anything reaches Claude:

| Limit | Env var | Default | What it does |
|---|---|---|---|
| Daily budget | `DAILY_BUDGET_USD` | `5` | Charges real token usage; stops at the cap. |
| Daily requests | `MAX_REQUESTS_PER_DAY` | `500` | Hard call ceiling. |
| Per-IP burst | `RATE_LIMIT_PER_MINUTE` | `20` | Stops one browser hammering the key. |

Set any of them to `0` to switch that check off. Every rejection is a `429`,
which the app treats as recoverable: a visitor who has entered their own key
falls through to calling Anthropic directly rather than just being blocked.
Responses carry `X-Budget-Spent-Usd` and `X-Requests-Today` headers so you can
watch the day's spend from the network tab.

**Two honest caveats.** The counters are in memory, so they are enforced *per
running instance* — a deployment that scales to N instances has roughly N times
these ceilings. And the dollar figure counts tokens only; server-side web search
is billed on top, so treat it as a floor on spend, not a bill.

**So set a spend limit on the key itself**, in the
[Anthropic console](https://console.anthropic.com/settings/limits). That is the
only ceiling nothing can exceed. Use a key scoped to this project so you can
revoke it without touching anything else. `createStore` in `api/_limits.mjs` is
the seam to swap in Upstash Redis or Vercel KV if you outgrow the in-memory
version.

To spend less per call, lower `effort` per task in `shared/tasks.js` or set
`ANTHROPIC_MODEL=claude-sonnet-5`.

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
| `DAILY_BUDGET_USD` | `5` | Daily spend cap, charged from token usage. `0` disables. |
| `MAX_REQUESTS_PER_DAY` | `500` | Daily request ceiling. `0` disables. |
| `RATE_LIMIT_PER_MINUTE` | `20` | Per-IP burst limit. `0` disables. |
| `API_PORT` | `8787` | Local dev API port. |
| `BASE_PATH` | `/` | Asset prefix. The Pages workflow sets `/<repo>/`. |
| `VITE_STATIC_ONLY` | unset | `1` builds for a host with no backend. |
