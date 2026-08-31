/**
 * Unit tests for the spend and traffic limits. No dependencies, no network:
 *
 *   npm run test:limits
 */
import { checkLimits, recordUsage, snapshot, costOf, __reset, LIMITS } from "../api/_limits.mjs";

let failed = 0;
const t = (label, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  " + extra : ""}`);
  if (!ok) failed++;
};

/* ---------------- pricing ---------------- */

const c = costOf({ input_tokens: 1e6, output_tokens: 1e6 }, "claude-opus-5");
t("opus-5 cost maths", Math.abs(c - 30) < 1e-9, `$${c}`);

const cached = costOf({ cache_read_input_tokens: 1e6 }, "claude-opus-5");
t("cache reads are charged, not ignored", Math.abs(cached - 5) < 1e-9, `$${cached}`);

// A model id we do not know must over-count, so an unrecognised model can never
// spend past the cap by being priced at zero.
const unknown = costOf({ input_tokens: 1e6 }, "claude-something-new-9");
t("unknown model falls back to the dearest rate", unknown >= 5, `$${unknown}`);

const typical = costOf({ input_tokens: 2000, output_tokens: 1500 }, "claude-opus-5");
t("a typical request is cheap", typical > 0 && typical < 0.05, `$${typical.toFixed(4)}`);

t("missing usage costs nothing", costOf(undefined, "claude-opus-5") === 0);

/* ---------------- the daily budget ---------------- */

__reset();
t("first request passes", checkLimits("1.1.1.1").ok);

recordUsage({ input_tokens: 1e6, output_tokens: 1e6 }, "claude-opus-5"); // $30, over the default $5
const blocked = checkLimits("1.1.1.1");
t("budget ceiling blocks once exceeded", !blocked.ok && blocked.status === 429);
t("the block says how to keep going", /own API key/.test(blocked.message));
t("snapshot reports the spend", snapshot().spentUsd === 30, JSON.stringify(snapshot()));

/* ---------------- per-IP burst ---------------- */

__reset();
for (let i = 0; i < LIMITS.perMinutePerIp; i++) checkLimits("2.2.2.2");
t("per-IP burst blocks that IP", !checkLimits("2.2.2.2").ok);
t("a different IP is unaffected", checkLimits("3.3.3.3").ok);

/* ---------------- switching a check off ---------------- */

__reset();
const savedBudget = LIMITS.budgetUsdPerDay;
LIMITS.budgetUsdPerDay = 0;
recordUsage({ input_tokens: 1e9, output_tokens: 1e9 }, "claude-opus-5");
t("budget 0 disables the budget check", checkLimits("4.4.4.4").ok);
LIMITS.budgetUsdPerDay = savedBudget;

console.log(failed ? `\n${failed} FAILED` : "\nAll checks passed.");
process.exit(failed ? 1 : 0);
