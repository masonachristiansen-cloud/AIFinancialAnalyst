/**
 * Every unit of AI work the app can request, defined once and shared by the
 * browser and the serverless function.
 *
 * Keeping the catalogue on the server is what stops /api/analyze from being an
 * open Claude proxy: a caller can only ask for a task that exists here, with a
 * payload that survives its own `build`. Arbitrary prompts are not reachable.
 */

export const RISK_LEVELS = ["conservative", "balanced", "aggressive"];

export const HORIZONS = {
  short: "< 1 yr",
  medium: "1-5 yrs",
  long: "5 yrs +",
};

const TICKER = /^[A-Z][A-Z.-]{0,9}$/;

/** Anything a caller sends becomes a clean ticker list or it does not pass. */
function tickers(list, { min = 1, max = 40 } = {}) {
  const out = [
    ...new Set(
      (Array.isArray(list) ? list : [])
        .map((t) => String(t || "").trim().toUpperCase())
        .filter((t) => TICKER.test(t))
    ),
  ];
  if (out.length < min) throw new Error("No valid tickers were supplied.");
  return out.slice(0, max);
}

function ticker(t) {
  const u = String(t || "").trim().toUpperCase();
  if (!TICKER.test(u)) throw new Error(`"${t}" is not a valid ticker.`);
  return u;
}

function risk(r) {
  return RISK_LEVELS.includes(r) ? r : "balanced";
}

function horizonLabel(h) {
  return HORIZONS[h] || HORIZONS.long;
}

/**
 * Free text coming back from one call and quoted into the next. Model output is
 * not trusted input: strip the characters that could restructure the next
 * prompt, and cap the length.
 */
function quote(s, cap = 400) {
  return String(s || "")
    .replace(/[^\w\s.,;:%+()/'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, cap);
}

const str = (description) => ({ type: "string", description });

/** JSON Schema helper - structured outputs want every key required and closed. */
function object(properties) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

export const TASKS = {
  /* ---------------------------------------------------------------
     Identify the holdings. Cheap, factual, runs on every load.
  --------------------------------------------------------------- */
  profile: {
    search: true,
    maxTokens: 2000,
    effort: "low",
    build: ({ holdings }) => {
      const list = tickers(holdings);
      return `Identify each of these tickers: ${list.join(", ")}.
name = the company or fund's listed name. industry = the specific industry it is listed under, not the broad sector. kind is "stock" or "fund".
Keep every string under 90 characters.`;
    },
    schema: object({
      holdings: {
        type: "array",
        items: object({
          ticker: str("the ticker symbol, uppercase"),
          name: str("the listed company or fund name"),
          industry: str("the specific listed industry"),
          sector: str("the broad sector"),
          kind: { type: "string", enum: ["stock", "fund"] },
        }),
      },
    }),
  },

  /* ---------------------------------------------------------------
     The strategist's read on the book as a whole.
  --------------------------------------------------------------- */
  read: {
    search: true,
    maxTokens: 4000,
    effort: "high",
    build: ({ holdings }) => {
      const list = tickers(holdings);
      return `Act as a portfolio strategist reviewing a client's book. They hold: ${list.join(", ")}.
Write a substantive read on the portfolio as a whole - not on individual names.
Be specific and willing to be critical. Never invent figures you are unsure of.
Keep every string under 300 characters.`;
    },
    schema: object({
      headline: str("one sentence capturing what kind of portfolio this is"),
      style: str("the investing style it implies and the kind of investor who builds it"),
      tilt: str("what it is genuinely overweight in, and how deliberate that looks"),
      overlap: str("which holdings move together and why - the hidden correlation a client would miss"),
      gap: str("the exposure it is missing that a strategist would flag first"),
      macro: str("the macro variables this book is most levered to - rates, dollar, capex cycles, consumer"),
      stress: str("the specific scenario that would hurt this portfolio most, and roughly how badly"),
      constructive: str("what a professional would do about it, in terms of exposures rather than named tickers"),
      plain: str("the whole read in four short sentences with no finance jargon at all"),
      plainStress: str("what could go wrong, said plainly"),
      plainAction: str("what to consider doing, said plainly"),
    }),
  },

  /* ---------------------------------------------------------------
     The recommendation engine - the heart of the Spotify analogy.
  --------------------------------------------------------------- */
  suggestions: {
    search: true,
    maxTokens: 3000,
    effort: "high",
    build: ({ holdings, risk: rk, horizon }) => {
      const list = tickers(holdings);
      const r = risk(rk);
      const hz = horizonLabel(horizon);
      return `An investor holds: ${list.join(", ")}.
Their stated risk tolerance is ${r} and their holding period is ${hz}.
Act as their analyst. Suggest 5 US-listed tickers they do NOT already own, chosen for THIS risk profile - a conservative investor should get lower-beta, cash-generative or defensive names, an aggressive one can take higher-volatility growth. At least two must diversify away from what they already own rather than doubling down.
"anchor" must be a ticker they already own or the word "portfolio" if it addresses the whole book.
"fit" is one sentence on why it suits a ${r} investor over ${hz}.
Keep every string under 160 characters.`;
    },
    schema: object({
      suggestions: {
        type: "array",
        items: object({
          ticker: str("the suggested US-listed ticker, uppercase"),
          name: str("the company or fund name"),
          sector: str("its sector"),
          anchor: str("a ticker they already own, or the word portfolio"),
          role: { type: "string", enum: ["core", "satellite", "diversifier"] },
          riskBand: { type: "string", enum: ["lower", "similar", "higher"] },
          fit: str("why it suits this investor's risk profile and horizon"),
        }),
      },
    }),
  },

  /* ---------------------------------------------------------------
     Initiation note on a suggested name.
  --------------------------------------------------------------- */
  sugNote: {
    search: true,
    maxTokens: 3000,
    effort: "high",
    build: ({ ticker: t, anchor, risk: rk, horizon }) => {
      const sym = ticker(t);
      const anc = quote(anchor, 12).toUpperCase() || "PORTFOLIO";
      const r = risk(rk);
      const hz = horizonLabel(horizon);
      return `Write an initiation note on ${sym} for an investor whose risk tolerance is ${r}, whose horizon is ${hz}, and who already owns ${anc}.
"fit" is what it adds alongside ${anc} - diversifying or more of the same.
"suitability" is why this suits a ${r} investor specifically - volatility, drawdown history, dividend, balance sheet.
Be concrete about numbers and dates. Never invent figures you are unsure of.
Keep every string under 240 characters.`;
    },
    schema: object({
      thesis: str("two sentences an analyst would open with"),
      catalyst: str("the specific near-term event or trend that could re-rate it"),
      valuation: str("how it is priced versus peers and its own history, with a multiple if you know one"),
      fit: str("what it adds alongside the anchor holding"),
      suitability: str("why this suits this investor's risk tolerance specifically"),
      risk: str("the main reason not to buy it"),
      plain: str("the same case in two sentences with no finance jargon"),
    }),
  },

  /* ---------------------------------------------------------------
     Short performance note on a holding.
  --------------------------------------------------------------- */
  note: {
    search: true,
    maxTokens: 2500,
    effort: "medium",
    build: ({ ticker: t, name, industry, standing }) => {
      const sym = ticker(t);
      const who =
        name && quote(name, 90) && quote(name, 90) !== sym
          ? `${sym} - ${quote(name, 90)}${industry && industry !== "-" ? ` (${quote(industry, 60)})` : ""}`
          : sym;

      // If a verdict already exists on the page, the note explains THAT call
      // rather than forming a second, possibly contradictory one.
      const figures =
        standing && typeof standing.stock === "number" && typeof standing.bench === "number"
          ? ` It returned ${standing.stock.toFixed(1)}% over that period against ${standing.bench.toFixed(1)}% for the index - a gap of ${standing.spread >= 0 ? "+" : ""}${Number(standing.spread).toFixed(1)} points.`
          : "";
      const period = quote(standing?.period, 40) || "past 3 months";
      const framing = standing
        ? `This security has already been measured as ${quote(standing.verdict, 30)} versus the S&P 500 over the ${period}.${figures} Take that measurement as given and explain why it happened. Do not re-rate it or dispute the figures. Set "verdict" to "${quote(standing.verdict, 30)}" and "period" to "${period}".`
        : `Judge its performance versus the S&P 500 over the past 3 months and set "verdict" accordingly.`;

      return `Explain how this security has performed and why, as a sell-side analyst would.
The security is: ${who}. Analyse that exact listing and no other company with a similar ticker or name.
${framing}
Run at most ONE web search and answer immediately from what it returns - speed matters more than exhaustiveness here.
Use exactly 2 drivers. Give analysis, not headlines. Keep every string under 200 characters.`;
    },
    schema: object({
      ticker: str("the ticker analysed"),
      subject: str("the full name of the company or fund you analysed"),
      verdict: { type: "string", enum: ["outperforming", "lagging", "in line"] },
      period: str("the period judged, e.g. past 3 months"),
      summary: str("two sentences on the move and its cause"),
      plain: str("the same with no jargon, two short sentences"),
      drivers: {
        type: "array",
        items: { type: "string" },
        description: "exactly two drivers",
      },
      context: str("the sector or macro backdrop - is this stock-specific or is the whole group moving"),
      implication: str("what this means for someone already holding it, in judgement terms not advice"),
      risk: str("what could break the thesis"),
    }),
  },

  /* ---------------------------------------------------------------
     The deeper report, only on request.
  --------------------------------------------------------------- */
  deep: {
    search: true,
    maxTokens: 4000,
    effort: "high",
    build: ({ ticker: t, name, industry, standing, short }) => {
      const sym = ticker(t);
      const who =
        name && quote(name, 90) && quote(name, 90) !== sym
          ? `${sym} - ${quote(name, 90)}${industry && industry !== "-" ? ` (${quote(industry, 60)})` : ""}`
          : sym;

      const measured =
        standing && typeof standing.stock === "number" && typeof standing.bench === "number"
          ? ` (${standing.stock.toFixed(1)}% versus ${standing.bench.toFixed(1)}% for the index)`
          : "";
      const prior = [
        standing
          ? `Standing measurement: ${quote(standing.verdict, 30)} versus the S&P 500 over the ${quote(standing.period, 40) || "past 3 months"}${measured}. These figures are fixed - do not restate them differently.`
          : "",
        short?.summary ? `The short note concluded: ${quote(short.summary)}` : "",
        Array.isArray(short?.drivers) && short.drivers.length
          ? `Drivers already cited: ${short.drivers.map((d) => quote(d, 160)).join("; ")}.`
          : "",
      ]
        .filter(Boolean)
        .join("\n");

      return `Write a full research note for a client who has already read the short version.
The security is: ${who}. Analyse that exact listing and no other company with a similar ticker or name.
${prior}
Build on that assessment - deepen it with the business, the numbers and both sides of the argument. Do NOT reverse or contradict the standing assessment. If the evidence you find genuinely contradicts it, do not silently change it: keep the assessment and state the contradiction in the "revision" field instead.
Leave "revision" as an empty string unless the deeper evidence genuinely conflicts with the standing assessment.
Be specific and even-handed. Never invent figures you are unsure of. Keep every string under 300 characters.`;
    },
    schema: object({
      subject: str("the full name of the company or fund you analysed"),
      business: str("what the company actually does and where its earnings come from"),
      changed: str("what has genuinely changed in the last two quarters - revenue, margins, guidance, with figures where you know them"),
      valuation: str("how it is priced against peers and its own history, with a multiple if you know one"),
      bull: str("the strongest case for owning it from here"),
      bear: str("the strongest case against"),
      watch: str("the specific data points, dates or releases to watch next"),
      revision: str("empty string unless the deeper evidence conflicts with the standing assessment"),
      plain: str("the whole note in three sentences with no jargon"),
    }),
  },

  /* ---------------------------------------------------------------
     One batched factual lookup that labels every row on the page.
  --------------------------------------------------------------- */
  verdicts: {
    search: true,
    maxTokens: 2000,
    effort: "low",
    build: ({ holdings }) => {
      const list = tickers(holdings);
      return `For each ticker, find its approximate total return over the past 3 months, and the S&P 500's total return over the same 3 months.
Tickers: ${list.join(", ")}.
This is a quick factual lookup, not analysis - one search pass, percentages only, no commentary.
benchmark3m = the S&P 500's 3-month percent return. return3m = that ticker's 3-month percent return. Use negative numbers for declines. Omit any ticker you cannot find.`;
    },
    schema: object({
      benchmark3m: { type: "number", description: "the S&P 500's 3-month percent return" },
      returns: {
        type: "array",
        items: object({
          ticker: str("the ticker, uppercase"),
          return3m: { type: "number", description: "that ticker's 3-month percent return" },
        }),
      },
    }),
  },
};

/** Shared system prompt - stable across every task, so it caches cleanly. */
export const SYSTEM = `You are the research engine behind a personal investment dashboard.
You write like a sell-side analyst: specific, even-handed, willing to be critical, and never padded.
Rules you never break:
- Never invent a figure, date or multiple you are not confident in. Omit it instead.
- Analyse the exact listing you are given, never a similarly named company.
- Everything you write is analysis and education for a private individual. It is never personalised investment advice, and you never tell the reader to buy or sell.
- Return only the requested structured object. No preamble, no commentary outside it.`;

export function getTask(name) {
  const task = Object.prototype.hasOwnProperty.call(TASKS, name) ? TASKS[name] : null;
  if (!task) throw new Error(`Unknown task "${name}".`);
  return task;
}
