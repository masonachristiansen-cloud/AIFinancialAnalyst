import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Plus, X, Sparkles, Newspaper, AlertTriangle, Check, Loader2,
  Wallet, Wifi, WifiOff, Trash2, ChevronDown, BookOpen, LineChart,
  Shield, Compass, RefreshCw, Layers
} from "lucide-react";

/* ------------------------------------------------------------------
   TOKENS
------------------------------------------------------------------ */
const C = {
  bg: "#0A0A0B",
  card: "#121214",
  card2: "#191919",
  rule: "#26241E",
  gold: "#C8A45C",
  goldSoft: "#E4C77E",
  green: "#7FB891",
  amber: "#D9A441",
  red: "#D9646B",
  text: "#F2EFE9",
  muted: "#8A857B",
};

const mono = {
  fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
  fontVariantNumeric: "tabular-nums",
  letterSpacing: "0.04em",
};
const sans = { fontFamily: "'Inter Tight', ui-sans-serif, system-ui, sans-serif" };
const display = {
  fontFamily: "'Cormorant Garamond', Georgia, 'Times New Roman', serif",
  fontWeight: 500,
  letterSpacing: "0.01em",
};
// small uppercase label, the quiet workhorse of the luxury look
const label = { fontSize: 10, letterSpacing: "0.18em", textTransform: "uppercase" };

const SEED = ["NVDA", "AAPL", "MSFT", "JPM", "COST", "VOO"];

const RISK = [
  { id: "conservative", label: "Conservative", Icon: Shield },
  { id: "balanced", label: "Balanced", Icon: Compass },
  { id: "aggressive", label: "Aggressive", Icon: LineChart },
];
const HORIZON = [
  { id: "short", label: "< 1 yr" },
  { id: "medium", label: "1–5 yrs" },
  { id: "long", label: "5 yrs +" },
];

const KNOWN_ETFS = new Set([
  "VOO","SPY","QQQ","VTI","IWM","ARKK","SCHD","VUG","VYM","DIA","XLK","XLF","XLE",
  "VEA","VWO","BND","AGG","GLD","SLV","IVV","VIG","JEPI","SMH","SOXX","TLT","EFA","RSP",
]);

const clock = (d) => (d ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "—");

/* ------------------------------------------------------------------
   NETWORK
------------------------------------------------------------------ */
const ENDPOINT = "https://api.anthropic.com/v1/messages";

let diagListener = null;
const onDiag = (fn) => { diagListener = fn; };
const logDiag = (e) => { if (diagListener) diagListener({ ...e, at: new Date() }); };

async function rawCall(prompt, useSearch, timeoutMs) {
  timeoutMs = timeoutMs || 120000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const body = {
      model: "claude-sonnet-4-6",
      max_tokens: 1000,
      messages: [{ role: "user", content: prompt }],
    };
    if (useSearch) body.tools = [{ type: "web_search_20250305", name: "web_search" }];

    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });

    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error(`Non-JSON reply (${res.status}): ${text.slice(0, 120)}`); }
    if (!res.ok || data.error) throw new Error(data?.error?.message || `Rejected with status ${res.status}`);

    const out = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    if (!out.trim()) throw new Error("Reply contained no text");
    logDiag({
      ok: true, stage: useSearch ? "with search" : "no search",
      message: `${res.status} · ${out.length} chars${data.stop_reason === "max_tokens" ? " · tail repaired" : ""}`,
    });
    return out;
  } catch (e) {
    if (e.name === "AbortError") {
      const t = new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
      logDiag({ ok: false, stage: useSearch ? "with search" : "no search", message: t.message });
      throw t;
    }
    if (e instanceof TypeError) {
      const b = new Error("The request never reached the API — the browser blocked it before sending (CORS or no network route).");
      logDiag({ ok: false, stage: useSearch ? "with search" : "no search", message: b.message });
      throw b;
    }
    logDiag({ ok: false, stage: useSearch ? "with search" : "no search", message: e.message });
    throw e;
  } finally { clearTimeout(timer); }
}

async function ask(prompt, timeoutMs) {
  try { return { text: await rawCall(prompt, true, timeoutMs), searched: true }; }
  catch (searchErr) {
    try { return { text: await rawCall(prompt, false, timeoutMs), searched: false }; }
    catch (plainErr) {
      const err = new Error(plainErr.message);
      err.searchMessage = searchErr.message;
      throw err;
    }
  }
}

const tryParse = (s) => { try { return JSON.parse(s); } catch { return undefined; } };

function closeOpen(t) {
  let out = t.replace(/,\s*$/, "");
  const stack = []; let inStr = false, esc = false;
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

function parseJSON(raw) {
  let t = String(raw || "").replace(/```json/gi, "").replace(/```/g, "").trim();
  const starts = [t.indexOf("{"), t.indexOf("[")].filter((i) => i >= 0);
  const st = starts.length ? Math.min(...starts) : -1;
  if (st > 0) t = t.slice(st);
  let v = tryParse(t);
  if (v !== undefined) return v;
  let work = t;
  for (let i = 0; i < 60; i++) {
    v = tryParse(closeOpen(work));
    if (v !== undefined) return v;
    const cut = Math.max(work.lastIndexOf(","), work.lastIndexOf("}"), work.lastIndexOf("]"));
    if (cut <= 0) break;
    work = work.slice(0, cut);
  }
  throw new Error("The reply was cut off before its JSON finished and couldn't be repaired.");
}

/* ------------------------------------------------------------------
   PARTS
------------------------------------------------------------------ */
function Badge({ ticker, size = 34 }) {
  return (
    <div className="shrink-0 rounded-full flex items-center justify-center"
      style={{
        width: size, height: size,
        background: "radial-gradient(circle at 30% 25%, #1C1B18, #0C0C0D)",
        border: `1px solid rgba(200,164,92,0.45)`,
        color: C.goldSoft,
        fontSize: size * 0.27, ...mono,
      }}>
      {ticker.slice(0, 4)}
    </div>
  );
}

function Chip({ children, color = C.muted }) {
  return (
    <span className="px-2 py-0.5 rounded-full whitespace-nowrap"
      style={{ ...label, fontSize: 9.5, color, border: `1px solid ${color}33`, background: "transparent" }}>
      {children}
    </span>
  );
}

function NoteBody({ note, plain, anchorLabel }) {
  if (!note || note.loading)
    return (
      <div className="flex items-center gap-2 text-xs py-2" style={{ color: C.muted }}>
        <Loader2 size={12} className="animate-spin" /> Writing the note…
      </div>
    );
  if (note.error)
    return <div className="text-xs py-2 break-words" style={{ color: C.red }}>{note.error}</div>;

  if (plain && note.plain)
    return <p className="text-sm leading-relaxed py-1">{note.plain}</p>;

  return (
    <div className="grid gap-2.5 py-1">
      {note.thesis && <p className="text-sm leading-relaxed">{note.thesis}</p>}
      {[
        ["Catalyst", note.catalyst],
        ["Valuation", note.valuation],
        [anchorLabel, note.fit],
        ["Suitability", note.suitability],
      ].filter(([, v]) => v).map(([k, v]) => (
        <div key={k} className="pl-3" style={{ borderLeft: `1px solid rgba(200,164,92,0.3)` }}>
          <div style={{ ...label, color: C.gold, marginBottom: 5 }}>{k}</div>
          <div className="text-sm leading-relaxed">{v}</div>
        </div>
      ))}
      {note.risk && (
        <div className="flex gap-2 text-xs rounded-xl p-2.5"
          style={{ background: "rgba(255,92,92,0.07)", border: `1px solid rgba(255,92,92,0.2)` }}>
          <AlertTriangle size={13} color={C.red} className="mt-0.5 shrink-0" />
          <span><span style={{ color: C.red }}>Risk — </span>{note.risk}</span>
        </div>
      )}
    </div>
  );
}

class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ background: C.bg, color: C.text, minHeight: "100vh", padding: 24, ...sans }}>
        <div className="rounded-2xl p-4 max-w-lg" style={{ background: C.card }}>
          <div className="text-sm font-semibold mb-1.5" style={{ color: C.red }}>Something broke while rendering</div>
          <div className="text-xs mb-3 break-words" style={{ color: C.muted }}>
            {String(this.state.error?.message || this.state.error)}
          </div>
          <button onClick={() => this.setState({ error: null })} className="text-xs px-3 py-1.5 rounded-full"
            style={{ background: C.gold, color: "#fff" }}>Reload the view</button>
        </div>
      </div>
    );
  }
}

/* ------------------------------------------------------------------
   APP
------------------------------------------------------------------ */
function PortfolioApp() {
  const [tab, setTab] = useState("portfolio");
  const [holdings, setHoldings] = useState(SEED);

  const [risk, setRisk] = useState("balanced");
  const [horizon, setHorizon] = useState("long");

  const [profile, setProfile] = useState(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [read, setRead] = useState(null);
  const [loadingRead, setLoadingRead] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [loadingSug, setLoadingSug] = useState(false);
  const [sugNotes, setSugNotes] = useState({});
  const [openSug, setOpenSug] = useState(null);
  const [analyses, setAnalyses] = useState({});
  const [openAnalysis, setOpenAnalysis] = useState(null);
  const [deep, setDeep] = useState({});
  const [verdicts, setVerdicts] = useState({});
  const [loadingVerdicts, setLoadingVerdicts] = useState(false);
  const [plainMode, setPlainMode] = useState(false);

  const [net, setNet] = useState({ state: "idle", detail: "" });
  const [updated, setUpdated] = useState(null);
  const [diag, setDiag] = useState([]);
  const [showDiag, setShowDiag] = useState(false);
  const [testing, setTesting] = useState(false);
  const [sheet, setSheet] = useState(null);

  // guards against an older, slower reply overwriting a newer one after a rerun
  const seqRef = useRef({});
  const nextSeq = (key) => {
    const n = (seqRef.current[key] || 0) + 1;
    seqRef.current[key] = n;
    return n;
  };
  const isCurrent = (key, n) => seqRef.current[key] === n;

  const verdictsRef = useRef({});
  const holdRef = useRef(holdings);
  holdRef.current = holdings;
  const riskRef = useRef({ risk, horizon });
  riskRef.current = { risk, horizon };
  verdictsRef.current = verdicts;

  useEffect(() => {
    onDiag((e) => setDiag((p) => [e, ...p].slice(0, 10)));
    return () => onDiag(null);
  }, []);

  const runConnectionTest = useCallback(async () => {
    setTesting(true);
    try {
      const out = await rawCall("Reply with the single word: OK", false, 30000);
      logDiag({ ok: true, stage: "manual test", message: out.trim().slice(0, 40) });
      setNet({ state: "live", detail: "" });
    } catch (e) {
      logDiag({ ok: false, stage: "manual test", message: e.message });
    } finally { setTesting(false); setShowDiag(true); }
  }, []);

  /* ---------- identify holdings: name, industry, sector ---------- */
  const loadProfile = useCallback(async () => {
    const list = holdRef.current;
    if (!list.length) return;
    setLoadingProfile(true);
    try {
      const { text, searched } = await ask(
        `Identify each of these tickers: ${list.join(", ")}.
Reply with ONLY this JSON, no prose. Keep every string under 90 characters:
{"holdings":[{"ticker":"AAPL","name":"Apple Inc.","industry":"Consumer Electronics","sector":"Technology","kind":"stock"}]}
name = the company or fund's listed name. industry = the specific industry it is listed under, not the broad sector.
kind is "stock" or "fund".`
      );
      const j = parseJSON(text);
      setProfile({ ...j, stale: !searched });
      setUpdated(new Date());
      setNet(searched ? { state: "live", detail: "" }
        : { state: "degraded", detail: "Web search unavailable — research is from model memory, so treat it as background rather than current." });
    } catch (e) {
      setNet({ state: "offline", detail: e.message + (e.searchMessage ? ` (search attempt: ${e.searchMessage})` : "") });
    } finally { setLoadingProfile(false); }
  }, []);

  /* ---------- the deep read: its own call, so it gets real room ---------- */
  const loadRead = useCallback(async () => {
    const list = holdRef.current;
    if (!list.length) return;
    setLoadingRead(true);
    try {
      const { text, searched } = await ask(
        `Act as a portfolio strategist reviewing a client's book. They hold: ${list.join(", ")}.
Write a substantive read on the portfolio as a whole — not on individual names.
Reply with ONLY this JSON, no prose. Keep every string under 300 characters:
{"headline":"one sentence capturing what kind of portfolio this is","style":"the investing style it implies and the kind of investor who builds it","tilt":"what it is genuinely overweight in, and how deliberate that looks","overlap":"which holdings move together and why — the hidden correlation a client would miss","gap":"the exposure it is missing that a strategist would flag first","macro":"the macro variables this book is most levered to — rates, dollar, capex cycles, consumer","stress":"the specific scenario that would hurt this portfolio most, and roughly how badly","constructive":"what a professional would do about it, in terms of exposures rather than named tickers","plain":"the whole read in four short sentences with no finance jargon at all","plainStress":"what could go wrong, said plainly","plainAction":"what to consider doing, said plainly"}
Be specific and willing to be critical. Never invent figures you are unsure of.`
      );
      setRead({ ...parseJSON(text), stale: !searched });
    } catch (e) {
      setRead({ error: e.message });
    } finally { setLoadingRead(false); }
  }, []);

  /* ---------- suggestions, shaped by the risk profile ---------- */
  const loadSuggestions = useCallback(async () => {
    const list = holdRef.current;
    if (!list.length) return;
    setLoadingSug(true);
    const { risk: rk, horizon: hz } = riskRef.current;
    const hzLabel = HORIZON.find((h) => h.id === hz)?.label || hz;
    try {
      const { text, searched } = await ask(
        `An investor holds: ${list.join(", ")}.
Their stated risk tolerance is ${rk} and their holding period is ${hzLabel}.
Act as their analyst. Suggest 5 US-listed tickers they do NOT already own, chosen for THIS risk profile — a conservative investor should get lower-beta, cash-generative or defensive names, an aggressive one can take higher-volatility growth. At least two must diversify away from what they already own rather than doubling down.
Reply with ONLY this JSON, no prose. Keep every string under 160 characters:
{"suggestions":[{"ticker":"AVGO","name":"Broadcom","sector":"Technology","anchor":"NVDA","role":"core|satellite|diversifier","riskBand":"lower|similar|higher","fit":"one sentence on why it suits a ${rk} investor over ${hzLabel}"}]}
anchor must be a ticker they already own or "portfolio" if it addresses the whole book.`
      );
      const j = parseJSON(text);
      setSuggestions((j.suggestions || []).map((s) => ({ ...s, stale: !searched })));
    } catch {
      setSuggestions([]);
    } finally { setLoadingSug(false); }
  }, []);

  const loadSugNote = useCallback(async (s) => {
    const key = `sug:${s.ticker}`;
    const seq = nextSeq(key);
    setSugNotes((p) => ({ ...p, [s.ticker]: { loading: true } }));
    const { risk: rk, horizon: hz } = riskRef.current;
    const hzLabel = HORIZON.find((h) => h.id === hz)?.label || hz;
    try {
      const { text, searched } = await ask(
        `Write an initiation note on ${s.ticker} for an investor whose risk tolerance is ${rk}, whose horizon is ${hzLabel}, and who already owns ${s.anchor}.
Reply with ONLY this JSON, no prose. Keep every string under 240 characters:
{"thesis":"two sentences an analyst would open with","catalyst":"the specific near-term event or trend that could re-rate it","valuation":"how it is priced versus peers and its own history, with a multiple if you know one","fit":"what it adds alongside ${s.anchor} — diversifying or more of the same","suitability":"why this suits a ${rk} investor specifically — volatility, drawdown history, dividend, balance sheet","risk":"the main reason not to buy it","plain":"the same case in two sentences with no finance jargon"}
Be concrete about numbers and dates. Never invent figures you are unsure of.`
      );
      if (!isCurrent(key, seq)) return;
      setSugNotes((p) => ({ ...p, [s.ticker]: { ...parseJSON(text), loading: false, stale: !searched } }));
    } catch (e) {
      if (!isCurrent(key, seq)) return;
      setSugNotes((p) => ({ ...p, [s.ticker]: { loading: false, error: e.message } }));
    }
  }, []);

  /* ---------- performance notes ---------- */
  const loadAnalysis = useCallback(async (ticker, ctx) => {
    const key = `note:${ticker}`;
    const seq = nextSeq(key);
    setAnalyses((p) => ({ ...p, [ticker]: { loading: true } }));
    try {
      const who = ctx?.name && ctx.name !== ticker
        ? `${ticker} — ${ctx.name}${ctx.industry && ctx.industry !== "—" ? ` (${ctx.industry})` : ""}`
        : ticker;

      // if the page already carries a verdict, the note explains THAT call
      // instead of forming a second, possibly contradictory one
      const standing = verdictsRef.current[ticker];
      const figures = standing && typeof standing.stock === "number" && typeof standing.bench === "number"
        ? ` It returned ${standing.stock.toFixed(1)}% over that period against ${standing.bench.toFixed(1)}% for the index — a gap of ${standing.spread >= 0 ? "+" : ""}${standing.spread.toFixed(1)} points.`
        : "";
      const framing = standing
        ? `This security has already been measured as ${standing.verdict} versus the S&P 500 over the ${standing.period || "past 3 months"}.${figures} Take that measurement as given and explain why it happened. Do not re-rate it or dispute the figures.`
        : `Judge its performance versus the S&P 500 over the past 3 months.`;
      const verdictFields = standing
        ? ""
        : `"verdict":"outperforming|lagging|in line","period":"past 3 months",`;

      const { text, searched } = await ask(
        `Explain how this security has performed and why, as a sell-side analyst would.
The security is: ${who}. Analyse that exact listing and no other company with a similar ticker or name.
${framing}
Run at most ONE web search and answer immediately from what it returns — speed matters more than exhaustiveness here.
Reply with ONLY this JSON, no prose. Keep every string under 200 characters:
{"ticker":"${ticker}","subject":"the full name of the company or fund you analysed",${verdictFields}"summary":"two sentences on the move and its cause","plain":"the same with no jargon, two short sentences","drivers":["driver","driver"],"context":"the sector or macro backdrop this move sits inside — is it stock-specific or is the whole group moving","implication":"what this means for someone already holding it, in judgement terms not advice","risk":"what could break the thesis"}
Use exactly 2 drivers. Give analysis, not headlines.`,
        60000
      );
      if (!isCurrent(key, seq)) return;
      const parsed = parseJSON(text);
      setAnalyses((p) => ({ ...p, [ticker]: { ...parsed, loading: false, stale: !searched } }));

      // a verdict formed here becomes the anchor everything else defers to
      if (!standing && parsed.verdict) {
        setVerdicts((pv) => ({
          ...pv,
          [ticker]: { verdict: parsed.verdict, period: parsed.period || "past 3 months", source: "note" },
        }));
      }
    } catch (e) {
      if (!isCurrent(key, seq)) return;
      setAnalyses((p) => ({ ...p, [ticker]: { loading: false, error: e.message } }));
    }
  }, []);

  /* ---------- stage two: the deeper report, only on request ---------- */
  const loadDeep = useCallback(async (ticker, ctx, short) => {
    const key = `deep:${ticker}`;
    const seq = nextSeq(key);
    setDeep((p) => ({ ...p, [ticker]: { loading: true } }));
    try {
      const who = ctx?.name && ctx.name !== ticker
        ? `${ticker} — ${ctx.name}${ctx.industry && ctx.industry !== "—" ? ` (${ctx.industry})` : ""}`
        : ticker;

      const standing = verdictsRef.current[ticker];
      // the deeper note extends the short one; it must not quietly reverse it
      const measured = standing && typeof standing.stock === "number" && typeof standing.bench === "number"
        ? ` (${standing.stock.toFixed(1)}% versus ${standing.bench.toFixed(1)}% for the index)`
        : "";
      const priorBlock = [
        standing ? `Standing measurement: ${standing.verdict} versus the S&P 500 over the ${standing.period || "past 3 months"}${measured}. These figures are fixed — do not restate them differently.` : "",
        short?.summary ? `The short note concluded: "${short.summary}"` : "",
        short?.drivers?.length ? `Drivers already cited: ${short.drivers.join("; ")}.` : "",
      ].filter(Boolean).join("\n");

      const { text, searched } = await ask(
        `Write a full research note for a client who has already read the short version.
The security is: ${who}. Analyse that exact listing and no other company with a similar ticker or name.
${priorBlock}
Build on that assessment — deepen it with the business, the numbers and both sides of the argument. Do NOT reverse or contradict the standing assessment. If the evidence you find genuinely contradicts it, do not silently change it: keep the assessment and state the contradiction in the "revision" field instead.
Reply with ONLY this JSON, no prose. Keep every string under 300 characters:
{"subject":"the full name of the company or fund you analysed","business":"what the company actually does and where its earnings come from","changed":"what has genuinely changed in the last two quarters — revenue, margins, guidance, with figures where you know them","valuation":"how it is priced against peers and its own history, with a multiple if you know one","bull":"the strongest case for owning it from here","bear":"the strongest case against","watch":"the specific data points, dates or releases to watch next","revision":"leave as an empty string unless the deeper evidence genuinely conflicts with the standing assessment — then say what conflicts and why","plain":"the whole note in three sentences with no jargon"}
Be specific and even-handed. Never invent figures you are unsure of.`
      );
      if (!isCurrent(key, seq)) return;
      setDeep((p) => ({ ...p, [ticker]: { ...parseJSON(text), loading: false, stale: !searched } }));
    } catch (e) {
      if (!isCurrent(key, seq)) return;
      setDeep((p) => ({ ...p, [ticker]: { loading: false, error: e.message } }));
    }
  }, []);

  /* ---------- verdict labels: one small batched call for the whole page,
     so every row is labelled without generating six full reports ---------- */
  const verdictRef = useRef(new Set());

  // the label is computed, not opined: a return gap either exists or it doesn't
  const rateVerdict = (spread) =>
    spread === null || Number.isNaN(spread) ? null
      : spread > 2 ? "outperforming"
      : spread < -2 ? "lagging"
      : "in line";

  const loadVerdicts = useCallback(async (tickers, attempt = 0) => {
    if (!tickers.length) return;
    setLoadingVerdicts(true);
    try {
      const { text } = await ask(
        `For each ticker, find its approximate total return over the past 3 months, and the S&P 500's total return over the same 3 months.
Tickers: ${tickers.join(", ")}.
This is a quick factual lookup, not analysis — one search pass, percentages only, no commentary.
Reply with ONLY this JSON, no prose:
{"benchmark3m":0,"returns":[{"ticker":"AAPL","return3m":0}]}
benchmark3m = the S&P 500's 3-month percent return. return3m = that ticker's 3-month percent return. Use negative numbers for declines. Omit any ticker you cannot find.`,
        45000
      );
      const j = parseJSON(text);
      const bench = typeof j.benchmark3m === "number" ? j.benchmark3m : null;
      const part = {};
      (j.returns || []).forEach((v) => {
        if (!v || !v.ticker || typeof v.return3m !== "number") return;
        const spread = bench === null ? null : v.return3m - bench;
        const verdict = rateVerdict(spread);
        if (!verdict) return;
        part[String(v.ticker).toUpperCase()] = {
          verdict, period: "past 3 months",
          stock: v.return3m, bench, spread, source: "batch",
        };
      });

      if (!Object.keys(part).length) throw new Error("No returns came back");

      setVerdicts((p) => {
        const next = { ...p };
        Object.entries(part).forEach(([t, v]) => {
          // a verdict established by a full note outranks the quick batch pass
          if (next[t]?.source === "note") return;
          next[t] = v;
        });
        return next;
      });

      // anything the lookup skipped stays eligible for a later attempt
      tickers.filter((t) => !part[t]).forEach((t) => verdictRef.current.delete(t));
    } catch {
      tickers.forEach((t) => verdictRef.current.delete(t));
      if (attempt === 0) {
        setTimeout(() => {
          tickers.forEach((t) => verdictRef.current.add(t));
          loadVerdicts(tickers, 1);
        }, 1200);
      }
    } finally { setLoadingVerdicts(false); }
  }, []);

  // fetched at load so every row is already labelled when the page is reached
  useEffect(() => {
    const missing = holdings.filter((t) => !verdictRef.current.has(t));
    if (!missing.length) return;
    missing.forEach((t) => verdictRef.current.add(t));
    loadVerdicts(missing);
  }, [holdings, loadVerdicts]);

  /* ---------- page-level research loads on mount; per-stock notes do not,
     they are fetched the first time a card is opened ---------- */
  useEffect(() => {
    loadProfile();
    loadRead();
    loadSuggestions();
  }, [loadProfile, loadRead, loadSuggestions]);

  const openNote = (row) => {
    if (openAnalysis === row.ticker) { setOpenAnalysis(null); return; }
    setOpenAnalysis(row.ticker);
    const a = analyses[row.ticker];
    if (!a || a.error) loadAnalysis(row.ticker, row);
  };

  // changing the risk profile re-runs suggestions and clears their notes
  const applyProfile = (nextRisk, nextHorizon) => {
    if (nextRisk) setRisk(nextRisk);
    if (nextHorizon) setHorizon(nextHorizon);
    riskRef.current = { risk: nextRisk || risk, horizon: nextHorizon || horizon };
    setSugNotes({});
    setOpenSug(null);
    setTimeout(loadSuggestions, 30);
  };

  /* ---------- derived (all local, no network) ---------- */
  const meta = useMemo(() => {
    const m = {};
    (profile?.holdings || []).forEach((h) => {
      if (h && h.ticker) m[String(h.ticker).toUpperCase()] = h;
    });
    return m;
  }, [profile]);

  const rows = useMemo(() => holdings.map((t) => {
    const m = meta[t] || {};
    return {
      ticker: t,
      name: m.name || t,
      industry: m.industry || "—",
      sector: m.sector || "Unclassified",
      fund: m.kind === "fund" || KNOWN_ETFS.has(t),
    };
  }), [holdings, meta]);

  // grouped by sector — the only structure left once the numbers are gone
  const grouped = useMemo(() => {
    const map = {};
    rows.forEach((r) => { (map[r.sector] = map[r.sector] || []).push(r); });
    return Object.entries(map).sort((a, b) => b[1].length - a[1].length);
  }, [rows]);

  /* ---------- sheet ---------- */
  const openAdd = () => setSheet({ mode: "add", ticker: "" });
  const openEdit = (r) => setSheet({ mode: "edit", ticker: r.ticker, name: r.name, industry: r.industry });

  const addTicker = (t) => {
    const u = String(t).trim().toUpperCase();
    if (!u) return;
    setHoldings((p) => (p.includes(u) ? p : [...p, u]));
    setSheet(null);
    setTimeout(() => { loadProfile(); loadRead(); }, 40);
  };

  const removeSheet = () => {
    const gone = sheet.ticker;
    setHoldings((p) => p.filter((t) => t !== gone));
    // drop cached research so re-adding the ticker fetches fresh
    verdictRef.current.delete(gone);
    setAnalyses((p) => { const c = { ...p }; delete c[gone]; return c; });
    setDeep((p) => { const c = { ...p }; delete c[gone]; return c; });
    setVerdicts((p) => { const c = { ...p }; delete c[gone]; return c; });
    if (openAnalysis === gone) setOpenAnalysis(null);
    setSheet(null);
    setTimeout(() => { loadProfile(); loadRead(); }, 40);
  };


  const NAV = [
    { id: "portfolio", label: "Portfolio", Icon: Wallet },
    { id: "ideas", label: "Suggested", Icon: Sparkles },
    { id: "analysis", label: "Performance", Icon: Newspaper },
  ];

  const busy =
    loadingProfile || loadingRead || loadingSug || loadingVerdicts ||
    Object.values(analyses).some((a) => a?.loading) ||
    Object.values(deep).some((d) => d?.loading) ||
    Object.values(sugNotes).some((n) => n?.loading);

  const ViewToggle = () => (
    <div className="flex gap-0.5 rounded-full p-0.5" style={{ background: C.card, border: `1px solid ${C.rule}` }}>
      <button onClick={() => setPlainMode(false)} className="px-3 py-1.5 rounded-full flex items-center gap-1.5"
        style={{
          ...label, fontSize: 9.5,
          background: plainMode ? "transparent" : `linear-gradient(120deg, ${C.gold}, ${C.goldSoft})`,
          color: plainMode ? C.muted : "#15130E",
        }}>
        <LineChart size={11} /> Analyst
      </button>
      <button onClick={() => setPlainMode(true)} className="px-3 py-1.5 rounded-full flex items-center gap-1.5"
        style={{
          ...label, fontSize: 9.5,
          background: plainMode ? `linear-gradient(120deg, ${C.gold}, ${C.goldSoft})` : "transparent",
          color: plainMode ? "#15130E" : C.muted,
        }}>
        <BookOpen size={11} /> Plain English
      </button>
    </div>
  );

  const GhostBtn = ({ onClick, children }) => (
    <button onClick={onClick} className="px-3 py-1.5 rounded-full flex items-center gap-1.5"
      style={{ ...label, fontSize: 9.5, color: C.gold, border: `1px solid rgba(200,164,92,0.35)`, background: "transparent" }}>
      {children}
    </button>
  );

  const bandColor = (b) => (b === "lower" ? C.green : b === "higher" ? C.amber : C.muted);
  const verdictColor = (v) => (v === "outperforming" ? C.green : v === "lagging" ? C.red : C.muted);

  const COLS = "auto 1fr auto auto";

  return (
    <div style={{ background: C.bg, color: C.text, minHeight: "100vh", ...sans }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600&family=Inter+Tight:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap');
        ::-webkit-scrollbar { width: 8px; }
        ::-webkit-scrollbar-thumb { background: ${C.rule}; border-radius: 8px; }
        .press:active { transform: scale(0.99); }
        @keyframes sweep { 0% { transform: translateX(-100%); } 100% { transform: translateX(420%); } }
        .press { transition: transform .12s ease; }
        @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
      `}</style>

      {/* low-key progress: a single gold hairline sweeping while research runs */}
      <div className="fixed top-0 left-0 right-0 z-40 overflow-hidden pointer-events-none"
        style={{ height: 2, background: busy ? "rgba(200,164,92,0.10)" : "transparent" }}>
        {busy && (
          <div style={{
            width: "24%", height: "100%",
            background: `linear-gradient(90deg, transparent, ${C.goldSoft}, transparent)`,
            animation: "sweep 1.4s ease-in-out infinite",
          }} />
        )}
      </div>

      <div className="mx-auto max-w-5xl px-4 pt-4 pb-28 lg:pb-8">
        {/* status */}
        {net.state === "offline" && (
          <div className="mb-3 rounded-2xl p-3 flex items-start gap-2.5"
            style={{ background: "rgba(255,92,92,0.09)", border: `1px solid rgba(255,92,92,0.28)` }}>
            <WifiOff size={15} color={C.red} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium" style={{ color: C.red }}>Research couldn't be fetched</div>
              <div className="text-xs mt-0.5 break-words" style={{ color: C.muted }}>{net.detail}</div>
            </div>
            <button onClick={() => { loadProfile(); loadRead(); loadSuggestions(); }}
              className="shrink-0 text-xs px-2.5 py-1.5 rounded-full" style={{ background: C.card, color: C.text }}>Retry</button>
          </div>
        )}
        {net.state === "degraded" && (
          <div className="mb-3 rounded-2xl p-3 flex items-start gap-2.5"
            style={{ background: "rgba(123,97,255,0.10)", border: `1px solid rgba(123,97,255,0.3)` }}>
            <AlertTriangle size={15} color={C.gold} className="mt-0.5 shrink-0" />
            <div className="text-xs" style={{ color: C.muted }}>{net.detail}</div>
          </div>
        )}

        <div className="mb-3 flex items-center gap-2 flex-wrap">
          <button onClick={runConnectionTest} className="px-2.5 py-1.5 rounded-full flex items-center gap-1.5"
            style={{ ...label, fontSize: 9, background: "transparent", color: C.muted, border: `1px solid ${C.rule}` }}>
            {testing ? <Loader2 size={11} className="animate-spin" /> : <Wifi size={11} />} Test connection
          </button>
          {!!diag.length && (
            <button onClick={() => setShowDiag((v) => !v)} className="px-2.5 py-1.5 rounded-full"
              style={{ ...label, fontSize: 9, background: "transparent", color: C.muted, border: `1px solid ${C.rule}` }}>
              {showDiag ? "Hide" : "Show"} request log ({diag.length})
            </button>
          )}
          <span className="text-xs" style={{ color: C.muted }}>Research as of {clock(updated)}</span>
        </div>

        {showDiag && !!diag.length && (
          <div className="mb-3 rounded-2xl p-3" style={{ background: C.card }}>
            <div className="grid gap-1.5">
              {diag.map((d, i) => (
                <div key={i} className="flex gap-2 text-xs items-start">
                  <span style={{ ...mono, color: C.muted }}>{clock(d.at)}</span>
                  <span className="shrink-0 px-1.5 rounded" style={{ background: C.card2, color: d.ok ? C.green : C.red }}>
                    {d.ok ? "ok" : "fail"}
                  </span>
                  <span style={{ color: C.muted }}>{d.stage}</span>
                  <span className="break-words min-w-0">{d.message}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ---------- header ---------- */}
        <div className="relative rounded-3xl overflow-hidden"
          style={{ background: "linear-gradient(135deg, #101011 0%, #0B0B0C 55%, #131210 100%)", border: `1px solid ${C.rule}` }}>
          {/* rotated gold outlines + faint sparks, echoing the reference */}
          <svg className="absolute inset-0 pointer-events-none" width="100%" height="100%" aria-hidden="true">
            <defs>
              <linearGradient id="gld" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={C.gold} stopOpacity="0.05" />
                <stop offset="45%" stopColor={C.goldSoft} stopOpacity="0.55" />
                <stop offset="100%" stopColor={C.gold} stopOpacity="0.05" />
              </linearGradient>
              <radialGradient id="spark">
                <stop offset="0%" stopColor="#fff" stopOpacity="0.85" />
                <stop offset="100%" stopColor="#fff" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect x="72%" y="-40" width="150" height="150" fill="none" stroke="url(#gld)" strokeWidth="1"
              transform="rotate(45 400 40)" />
            <rect x="60%" y="40" width="210" height="210" fill="none" stroke="url(#gld)" strokeWidth="1"
              transform="rotate(45 460 120)" />
            {[[78, 22, 2.5], [88, 62, 1.8], [69, 78, 2], [94, 30, 1.4], [61, 18, 1.6]].map(([x, y, r], i) => (
              <circle key={i} cx={`${x}%`} cy={`${y}%`} r={r} fill="url(#spark)" />
            ))}
          </svg>

          <div className="relative p-5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div style={{ ...label, color: C.gold }}>Portfolio composition</div>
              <div className="mt-1.5" style={{ ...display, fontSize: 40, lineHeight: 1.05 }}>
                {rows.length} {rows.length === 1 ? "Position" : "Positions"}
              </div>
              <div className="mt-1.5 text-xs" style={{ color: C.muted }}>
                {grouped.length} {grouped.length === 1 ? "sector" : "sectors"} represented · fundamental research, no market pricing
              </div>
            </div>
            <button onClick={openAdd} className="press rounded-full flex items-center justify-center shrink-0"
              style={{
                width: 44, height: 44,
                background: `linear-gradient(120deg, ${C.gold}, ${C.goldSoft})`,
                color: "#15130E", boxShadow: "0 8px 26px rgba(200,164,92,0.22)",
              }}
              aria-label="Add a position">
              <Plus size={21} />
            </button>
          </div>
        </div>

        {/* desktop tabs */}
        <div className="hidden lg:flex gap-2 mt-5">
          {NAV.map((n) => (
            <button key={n.id} onClick={() => setTab(n.id)} className="px-4 py-2 rounded-full"
              style={{
                ...label, fontSize: 10,
                background: tab === n.id ? `linear-gradient(120deg, ${C.gold}, ${C.goldSoft})` : "transparent",
                color: tab === n.id ? "#15130E" : C.muted,
                border: `1px solid ${tab === n.id ? "transparent" : C.rule}`,
              }}>
              {n.label}
            </button>
          ))}
        </div>

        {/* ================= PORTFOLIO ================= */}
        {tab === "portfolio" && (
          <div className="mt-5 grid gap-5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <ViewToggle />
              <GhostBtn onClick={loadRead}><RefreshCw size={11} /> Rerun read</GhostBtn>
            </div>

            {/* the read */}
            <div className="rounded-2xl p-5" style={{ background: C.card, border: `1px solid ${C.rule}` }}>
              <div className="flex items-center gap-2 mb-4">
                <Layers size={14} color={C.gold} />
                <h2 style={{ ...label, color: C.gold }}>Read on this portfolio</h2>
                {loadingRead && <Loader2 size={12} className="animate-spin" color={C.muted} />}
              </div>

              {loadingRead && !read && (
                <div className="grid gap-2.5">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="h-12 rounded-xl animate-pulse" style={{ background: C.card2 }} />
                  ))}
                </div>
              )}

              {read?.error && (
                <div className="text-xs" style={{ color: C.red }}>
                  <div className="break-words mb-1">{read.error}</div>
                  <button onClick={loadRead} className="underline">Try again</button>
                </div>
              )}

              {read && !read.error && (
                <div className="grid gap-4">
                  {read.headline && (
                    <p style={{ ...display, fontSize: 24, lineHeight: 1.25 }}>{read.headline}</p>
                  )}
                  {read.stale && (
                    <div className="text-xs px-2 py-1 rounded" style={{ background: C.card2, color: C.muted }}>
                      Written without a live search — background only.
                    </div>
                  )}

                  {plainMode ? (
                    <>
                      {read.plain && <p className="text-sm leading-relaxed">{read.plain}</p>}
                      {(read.plainStress || read.stress) && (
                        <div className="rounded-xl p-3.5" style={{ background: "rgba(217,100,107,0.06)", border: `1px solid rgba(217,100,107,0.22)` }}>
                          <div style={{ ...label, color: C.red, marginBottom: 4 }}>What could go wrong</div>
                          <div className="text-sm leading-relaxed">{read.plainStress || read.stress}</div>
                        </div>
                      )}
                      {(read.plainAction || read.constructive) && (
                        <div className="rounded-xl p-3.5" style={{ background: "rgba(127,184,145,0.06)", border: `1px solid rgba(127,184,145,0.22)` }}>
                          <div style={{ ...label, color: C.green, marginBottom: 4 }}>What to consider</div>
                          <div className="text-sm leading-relaxed">{read.plainAction || read.constructive}</div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {[
                        ["Style", read.style],
                        ["Tilt", read.tilt],
                        ["Hidden overlap", read.overlap],
                        ["Gap", read.gap],
                        ["Macro exposure", read.macro],
                      ].filter(([, v]) => v).map(([k, v]) => (
                        <div key={k} className="pl-3" style={{ borderLeft: `1px solid rgba(200,164,92,0.35)` }}>
                          <div style={{ ...label, color: C.gold, marginBottom: 5 }}>{k}</div>
                          <div className="text-sm leading-relaxed">{v}</div>
                        </div>
                      ))}
                      {read.stress && (
                        <div className="rounded-xl p-3.5" style={{ background: "rgba(217,100,107,0.06)", border: `1px solid rgba(217,100,107,0.22)` }}>
                          <div style={{ ...label, color: C.red, marginBottom: 4 }}>Stress case</div>
                          <div className="text-sm leading-relaxed">{read.stress}</div>
                        </div>
                      )}
                      {read.constructive && (
                        <div className="rounded-xl p-3.5" style={{ background: "rgba(127,184,145,0.06)", border: `1px solid rgba(127,184,145,0.22)` }}>
                          <div style={{ ...label, color: C.green, marginBottom: 4 }}>What a strategist would do</div>
                          <div className="text-sm leading-relaxed">{read.constructive}</div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* holdings */}
            <div>
              <div className="flex items-center justify-between gap-3 mb-3">
                <h2 style={{ ...display, fontSize: 22 }}>Positions</h2>
                <div className="flex items-center gap-2.5">
                  <span className="text-xs" style={{ color: C.muted }}>
                    {loadingProfile ? "Classifying…" : "Select to divest"}
                  </span>
                  <button onClick={openAdd} className="press rounded-full flex items-center justify-center shrink-0"
                    style={{
                      width: 30, height: 30,
                      border: `1px solid rgba(200,164,92,0.4)`, color: C.goldSoft, background: "transparent",
                    }}
                    aria-label="Add a position">
                    <Plus size={15} />
                  </button>
                </div>
              </div>

              <div className="grid gap-3">
                {grouped.map(([sector, list]) => (
                  <div key={sector} className="rounded-2xl overflow-hidden"
                    style={{ background: C.card, border: `1px solid ${C.rule}` }}>
                    <div className="px-4 py-2.5 flex items-center justify-between"
                      style={{ borderBottom: `1px solid ${C.rule}` }}>
                      <span style={{ ...label, color: C.gold }}>{sector}</span>
                      <span style={{ ...label, color: C.muted }}>{list.length}</span>
                    </div>
                    {list.map((r, i) => (
                      <button key={r.ticker} onClick={() => openEdit(r)}
                        className="press w-full text-left px-4 py-3.5 flex items-center gap-3.5"
                        style={{ borderBottom: i === list.length - 1 ? "none" : `1px solid ${C.rule}` }}>
                        <Badge ticker={r.ticker} size={40} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate" style={{ ...display, fontSize: 18 }}>{r.name}</div>
                          <div className="text-xs mt-0.5 truncate" style={{ color: C.muted }}>{r.industry}</div>
                        </div>
                        <div className="shrink-0 flex items-center gap-2">
                          {r.fund && <Chip>fund</Chip>}
                          <span className="px-2 py-0.5 rounded-full"
                            style={{ ...mono, fontSize: 10, color: C.goldSoft, border: `1px solid rgba(200,164,92,0.3)` }}>
                            {r.ticker}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ================= SUGGESTED ================= */}
        {tab === "ideas" && (
          <div className="mt-5 grid gap-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <ViewToggle />
              <GhostBtn onClick={loadSuggestions}>
                {loadingSug ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} Refresh
              </GhostBtn>
            </div>

            <div className="rounded-2xl p-4" style={{ background: C.card, border: `1px solid ${C.rule}` }}>
              <div style={{ ...label, color: C.gold, marginBottom: 10 }}>Screening mandate</div>
              <div className="flex flex-wrap gap-2">
                {RISK.map(({ id, label: rl, Icon }) => (
                  <button key={id} onClick={() => applyProfile(id, null)}
                    className="px-3 py-1.5 rounded-full flex items-center gap-1.5"
                    style={{
                      ...label, fontSize: 9.5,
                      background: risk === id ? `linear-gradient(120deg, ${C.gold}, ${C.goldSoft})` : "transparent",
                      color: risk === id ? "#15130E" : C.muted,
                      border: `1px solid ${risk === id ? "transparent" : C.rule}`,
                    }}>
                    <Icon size={11} /> {rl}
                  </button>
                ))}
                <span className="w-px my-1" style={{ background: C.rule }} />
                {HORIZON.map(({ id, label: hl }) => (
                  <button key={id} onClick={() => applyProfile(null, id)} className="px-3 py-1.5 rounded-full"
                    style={{
                      ...mono, fontSize: 10,
                      background: horizon === id ? `linear-gradient(120deg, ${C.gold}, ${C.goldSoft})` : "transparent",
                      color: horizon === id ? "#15130E" : C.muted,
                      border: `1px solid ${horizon === id ? "transparent" : C.rule}`,
                    }}>
                    {hl}
                  </button>
                ))}
              </div>
            </div>

            {loadingSug && !suggestions.length && [0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-[92px] rounded-2xl animate-pulse" style={{ background: C.card }} />
            ))}

            {!loadingSug && !suggestions.length && (
              <div className="rounded-2xl p-5 text-sm" style={{ background: C.card, color: C.muted, border: `1px solid ${C.rule}` }}>
                No suggestions yet — tap Refresh.
              </div>
            )}

            {suggestions.map((s) => {
              const open = openSug === s.ticker;
              return (
                <div key={s.ticker} className="rounded-2xl overflow-hidden"
                  style={{ background: C.card, border: `1px solid ${open ? "rgba(200,164,92,0.35)" : C.rule}` }}>
                  <div className="p-4 flex items-start gap-3.5">
                    <Badge ticker={s.ticker} size={42} />
                    <button className="min-w-0 flex-1 text-left" onClick={() => {
                      const next = open ? null : s.ticker;
                      setOpenSug(next);
                      if (next && !sugNotes[s.ticker]) loadSugNote(s);
                    }}>
                      <div className="flex items-center gap-2">
                        <span className="truncate" style={{ ...display, fontSize: 19 }}>{s.name}</span>
                        <ChevronDown size={13} color={C.gold}
                          style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform .15s" }} />
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-2">
                        {s.sector && <Chip>{s.sector}</Chip>}
                        {s.role && <Chip color={C.gold}>{s.role}</Chip>}
                        {s.riskBand && <Chip color={bandColor(s.riskBand)}>{s.riskBand} risk</Chip>}
                      </div>
                      <div className="text-xs mt-2 leading-relaxed" style={{ color: C.muted }}>
                        {s.anchor && s.anchor !== "portfolio" && (
                          <>Because you own <span style={{ ...mono, color: C.goldSoft }}>{s.anchor}</span> · </>
                        )}
                        {s.fit}
                      </div>
                    </button>
                    <button onClick={() => addTicker(s.ticker)}
                      className="shrink-0 rounded-full flex items-center justify-center"
                      style={{ width: 28, height: 28, border: `1px solid rgba(200,164,92,0.4)`, color: C.goldSoft }}
                      aria-label={`Add ${s.ticker}`}>
                      <Plus size={14} />
                    </button>
                  </div>
                  {open && (
                    <div className="px-4 pb-4" style={{ borderTop: `1px solid ${C.rule}` }}>
                      <NoteBody note={sugNotes[s.ticker]} plain={plainMode}
                        anchorLabel={`Fit next to ${s.anchor}`} />
                      {sugNotes[s.ticker]?.error && (
                        <button onClick={() => loadSugNote(s)} className="text-xs underline" style={{ color: C.red }}>
                          Try again
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* ================= PERFORMANCE ================= */}
        {tab === "analysis" && (
          <div className="mt-5 grid gap-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <ViewToggle />
              <span className="text-xs" style={{ color: C.muted }}>
                {loadingVerdicts ? "Benchmarking positions…" : "Select a position for the full note"}
              </span>
            </div>

            {rows.map((r) => {
              const a = analyses[r.ticker];
              const d = deep[r.ticker];
              // single source of truth — the chip never disagrees with the notes below it
              const v = verdicts[r.ticker]?.verdict || null;
              const period = verdicts[r.ticker]?.period;
              const open = openAnalysis === r.ticker;
              return (
                <div key={r.ticker} className="rounded-2xl overflow-hidden"
                  style={{ background: C.card, border: `1px solid ${open ? "rgba(200,164,92,0.35)" : C.rule}` }}>
                  <button onClick={() => openNote(r)}
                    className="press w-full text-left p-4 flex items-center gap-3.5">
                    <Badge ticker={r.ticker} size={38} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate" style={{ ...display, fontSize: 19 }}>{r.name}</div>
                      <div className="text-xs truncate mt-0.5" style={{ color: C.muted }}>{r.industry}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {v ? (
                        <div className="flex flex-col items-end gap-1">
                          <Chip color={verdictColor(v)}>{v}</Chip>
                          {typeof verdicts[r.ticker]?.spread === "number" && (
                            <span style={{ ...mono, fontSize: 9.5, color: C.muted }}>
                              {verdicts[r.ticker].spread >= 0 ? "+" : ""}
                              {verdicts[r.ticker].spread.toFixed(1)} pts vs S&amp;P · 3m
                            </span>
                          )}
                        </div>
                      ) : loadingVerdicts ? (
                        <span className="rounded-full animate-pulse"
                          style={{ display: "inline-block", width: 72, height: 16, background: C.card2 }} />
                      ) : null}
                      {a?.loading && <Loader2 size={13} className="animate-spin" color={C.gold} />}
                      <ChevronDown size={14} color={C.gold}
                        style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform .15s" }} />
                    </div>
                  </button>

                  {open && (
                    <div className="px-4 pb-4" style={{ borderTop: `1px solid ${C.rule}` }}>
                      {(!a || a.loading) && (
                        <div className="pt-4 grid gap-2">
                          <div className="flex items-center gap-2 text-xs mb-1" style={{ color: C.muted }}>
                            <Loader2 size={12} className="animate-spin" /> Pulling the note…
                          </div>
                          {[0, 1, 2].map((i) => (
                            <div key={i} className="h-4 rounded animate-pulse"
                              style={{ background: C.card2, width: i === 2 ? "70%" : "100%" }} />
                          ))}
                        </div>
                      )}

                      {a && a.error && (
                        <div className="text-xs pt-4" style={{ color: C.red }}>
                          <div className="break-words">{a.error}</div>
                          <button onClick={() => loadAnalysis(r.ticker, r)} className="underline mt-1">Try again</button>
                        </div>
                      )}

                      {a && !a.loading && !a.error && (
                        <div className="pt-4">
                          <div className="flex items-center justify-between gap-2 mb-3">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {period && <Chip>{period}</Chip>}
                              {a.stale && <Chip color={C.muted}>no live search</Chip>}
                              {a.subject && r.name !== r.ticker &&
                                !a.subject.toLowerCase().includes(r.name.split(" ")[0].toLowerCase()) && (
                                <Chip color={C.amber}>note covers {a.subject}</Chip>
                              )}
                            </div>
                            <button onClick={() => loadAnalysis(r.ticker, r)} className="px-2 py-1 rounded-full"
                              style={{ ...label, fontSize: 9, color: C.gold, border: `1px solid rgba(200,164,92,0.3)` }}>
                              <RefreshCw size={10} className="inline" /> Rerun
                            </button>
                          </div>

                          {plainMode ? (
                            <p className="text-sm leading-relaxed">{a.plain || a.summary}</p>
                          ) : (
                            <>
                              <p className="text-sm leading-relaxed mb-4">{a.summary}</p>

                              {!!(a.drivers || []).length && (
                                <div className="mb-4 pl-3" style={{ borderLeft: `1px solid rgba(200,164,92,0.35)` }}>
                                  <div style={{ ...label, color: C.gold, marginBottom: 6 }}>What's driving it</div>
                                  <ul className="grid gap-1.5">
                                    {a.drivers.map((d, i) => (
                                      <li key={i} className="text-sm flex gap-2 leading-relaxed">
                                        <Check size={13} className="mt-1 shrink-0" color={C.green} />
                                        <span>{d}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              {[["Backdrop", a.context], ["What it means for a holder", a.implication]]
                                .filter(([, v]) => v).map(([k, v]) => (
                                <div key={k} className="mb-4 pl-3" style={{ borderLeft: `1px solid rgba(200,164,92,0.35)` }}>
                                  <div style={{ ...label, color: C.gold, marginBottom: 6 }}>{k}</div>
                                  <div className="text-sm leading-relaxed">{v}</div>
                                </div>
                              ))}

                              {a.risk && (
                                <div className="rounded-xl p-3.5"
                                  style={{ background: "rgba(217,100,107,0.06)", border: `1px solid rgba(217,100,107,0.22)` }}>
                                  <div style={{ ...label, color: C.red, marginBottom: 4 }}>Risk to the thesis</div>
                                  <div className="text-sm leading-relaxed">{a.risk}</div>
                                </div>
                              )}
                            </>
                          )}

                          {/* ---- stage two ---- */}
                          {!d && (
                            <button onClick={() => loadDeep(r.ticker, r, a)}
                              className="press w-full mt-4 py-2.5 rounded-full flex items-center justify-center gap-2"
                              style={{ ...label, fontSize: 9.5, color: C.gold, border: `1px solid rgba(200,164,92,0.35)` }}>
                              <Layers size={11} /> Deeper research
                            </button>
                          )}

                          {d?.loading && (
                            <div className="mt-4 grid gap-2">
                              <div className="flex items-center gap-2 text-xs mb-1" style={{ color: C.muted }}>
                                <Loader2 size={12} className="animate-spin" /> Building the full note…
                              </div>
                              {[0, 1, 2, 3].map((i) => (
                                <div key={i} className="h-4 rounded animate-pulse"
                                  style={{ background: C.card2, width: i === 3 ? "60%" : "100%" }} />
                              ))}
                            </div>
                          )}

                          {d?.error && (
                            <div className="text-xs mt-4" style={{ color: C.red }}>
                              <div className="break-words">{d.error}</div>
                              <button onClick={() => loadDeep(r.ticker, r, a)} className="underline mt-1">Try again</button>
                            </div>
                          )}

                          {d && !d.loading && !d.error && (
                            <div className="mt-5 pt-4" style={{ borderTop: `1px solid ${C.rule}` }}>
                              {d.revision && String(d.revision).trim() && (
                                <div className="flex gap-2 rounded-xl p-3 mb-3.5"
                                  style={{ background: "rgba(217,164,65,0.07)", border: `1px solid rgba(217,164,65,0.28)` }}>
                                  <AlertTriangle size={13} color={C.amber} className="mt-0.5 shrink-0" />
                                  <div>
                                    <div style={{ ...label, color: C.amber, marginBottom: 3 }}>
                                      Deeper evidence complicates the {v || "standing"} call
                                    </div>
                                    <div className="text-sm leading-relaxed">{d.revision}</div>
                                  </div>
                                </div>
                              )}

                              <div className="flex items-center justify-between gap-2 mb-3.5">
                                <span style={{ ...label, color: C.gold }}>Full research note</span>
                                <button onClick={() => loadDeep(r.ticker, r, a)} className="px-2 py-1 rounded-full"
                                  style={{ ...label, fontSize: 9, color: C.muted, border: `1px solid ${C.rule}` }}>
                                  <RefreshCw size={10} className="inline" /> Rerun
                                </button>
                              </div>

                              {plainMode && d.plain ? (
                                <p className="text-sm leading-relaxed">{d.plain}</p>
                              ) : (
                                <div className="grid gap-4">
                                  {[["The business", d.business], ["What's changed", d.changed],
                                    ["Valuation", d.valuation], ["What to watch", d.watch]]
                                    .filter(([, v]) => v).map(([k, v]) => (
                                    <div key={k} className="pl-3" style={{ borderLeft: `1px solid rgba(200,164,92,0.35)` }}>
                                      <div style={{ ...label, color: C.gold, marginBottom: 5 }}>{k}</div>
                                      <div className="text-sm leading-relaxed">{v}</div>
                                    </div>
                                  ))}
                                  <div className="grid gap-2.5 sm:grid-cols-2">
                                    {d.bull && (
                                      <div className="rounded-xl p-3.5"
                                        style={{ background: "rgba(127,184,145,0.06)", border: `1px solid rgba(127,184,145,0.22)` }}>
                                        <div style={{ ...label, color: C.green, marginBottom: 4 }}>Bull case</div>
                                        <div className="text-sm leading-relaxed">{d.bull}</div>
                                      </div>
                                    )}
                                    {d.bear && (
                                      <div className="rounded-xl p-3.5"
                                        style={{ background: "rgba(217,100,107,0.06)", border: `1px solid rgba(217,100,107,0.22)` }}>
                                        <div style={{ ...label, color: C.red, marginBottom: 4 }}>Bear case</div>
                                        <div className="text-sm leading-relaxed">{d.bear}</div>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-8 rounded-2xl p-4" style={{ background: C.card, border: `1px solid ${C.rule}` }}>
          <div style={{ ...label, color: C.gold, marginBottom: 8 }}>About this tool</div>
          <p className="text-xs leading-relaxed" style={{ color: C.muted }}>
            This is a research terminal, not a brokerage screen. It carries no live quotes, valuations or position sizing by
            design — the intent is qualitative rather than transactional. What it does instead: characterise the portfolio
            you hold and where it is concentrated, screen new positions against the risk tolerance and holding period you
            set, and explain why each of your positions has performed as it has, with the drivers, sector backdrop and
            risks to the thesis laid out. Notes are generated on request and reflect the sources available at that moment.
            Treat them as an analyst's opinion for your own due diligence, not as a recommendation to buy or sell, and
            confirm anything time-sensitive — earnings dates, guidance, valuation multiples — against a live source before
            you act on it.
          </p>
        </div>
      </div>

      {/* bottom nav */}
      <div className="lg:hidden fixed bottom-0 left-0 right-0 flex items-center justify-around px-2 py-3"
        style={{ background: "rgba(10,10,11,0.94)", borderTop: `1px solid ${C.rule}`, backdropFilter: "blur(12px)" }}>
        {NAV.map((n) => (
          <button key={n.id} onClick={() => setTab(n.id)} className="flex flex-col items-center gap-1.5 px-3 py-1"
            style={{ color: tab === n.id ? C.goldSoft : C.muted }}>
            <n.Icon size={18} />
            <span style={{ ...label, fontSize: 9 }}>{n.label}</span>
          </button>
        ))}
      </div>

      {/* sheet */}
      {sheet && (
        <div className="fixed inset-0 z-50 flex items-end lg:items-center justify-center"
          style={{ background: "rgba(0,0,0,0.6)" }} onClick={() => setSheet(null)}>
          <div className="w-full lg:max-w-sm rounded-t-3xl lg:rounded-3xl p-4"
            style={{ background: C.bg, border: `1px solid ${C.rule}` }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <button onClick={() => setSheet(null)} style={{ color: C.muted }} aria-label="Close"><X size={20} /></button>
              <span className="text-sm font-medium">{sheet.mode === "add" ? "Add a holding" : "Holding"}</span>
              <span style={{ width: 20 }} />
            </div>

            <div className="flex flex-col items-center gap-2 mb-5">
              <Badge ticker={sheet.ticker || "?"} size={58} />
              {sheet.mode === "add" ? (
                <input autoFocus value={sheet.ticker}
                  onChange={(e) => setSheet({ ...sheet, ticker: e.target.value.toUpperCase().replace(/[^A-Z.]/g, "") })}
                  onKeyDown={(e) => { if (e.key === "Enter") addTicker(sheet.ticker); }}
                  placeholder="TICKER" className="text-center text-2xl bg-transparent outline-none w-44 rounded-xl py-2"
                  style={{ ...mono, color: C.goldSoft, border: `1px solid rgba(200,164,92,0.35)` }} />
              ) : (
                <>
                  <div className="text-xl" style={{ ...mono, color: C.goldSoft }}>{sheet.ticker}</div>
                  <div className="text-center" style={{ ...display, fontSize: 21 }}>{sheet.name}</div>
                  <div className="text-xs" style={{ color: C.muted }}>{sheet.industry}</div>
                </>
              )}
            </div>

            <div className="flex gap-2.5">
              {sheet.mode === "edit" ? (
                <button onClick={removeSheet} className="press flex-1 rounded-2xl py-3 flex items-center justify-center gap-2 text-sm font-medium"
                  style={{ background: C.card, color: C.red }}>
                  <Trash2 size={15} /> Remove from portfolio
                </button>
              ) : (
                <button onClick={() => addTicker(sheet.ticker)} disabled={!sheet.ticker.trim()}
                  className="press flex-1 rounded-2xl py-3 text-sm font-semibold"
                  style={{
                    background: !sheet.ticker.trim() ? C.card2 : `linear-gradient(120deg, ${C.gold}, ${C.goldSoft})`,
                    color: !sheet.ticker.trim() ? C.muted : "#15130E",
                  }}>
                  Add to portfolio
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return <Boundary><PortfolioApp /></Boundary>;
}