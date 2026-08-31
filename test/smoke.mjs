/**
 * End-to-end smoke test.
 *
 * Runs against a built site with the API reachable. It deliberately expects the
 * API to have NO key: the point is that the app stays usable and says clearly
 * what is wrong, rather than rendering a blank page.
 *
 *   npm run build && npm run preview   # terminal 1 (also starts nothing else)
 *   npm run dev:api                    # terminal 2
 *   npm run test:smoke                 # terminal 3
 *
 * Requires playwright, which is not a project dependency:
 *   npm i -D playwright && npx playwright install chromium
 */
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://localhost:4173";
const errors = [];
const failures = [];

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
);
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });

// crashes only. Network console errors are expected here: the API is
// deliberately running without a key, and the app is meant to survive that.
const crashes = [];
page.on("pageerror", (e) => { crashes.push(`pageerror: ${e.message}`); errors.push(`pageerror: ${e.message}`); });
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});

const check = (label, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  " + extra : ""}`);
  if (!ok) failures.push(label);
};

/* ---------- 1. default load ---------- */
await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);

const heading = await page.locator("text=Positions").first().textContent().catch(() => null);
check("app renders the portfolio header", Boolean(heading), heading || "");

const seeded = await page.locator("text=NVDA").count();
check("seed holdings render", seeded > 0, `${seeded} NVDA nodes`);

// The API has no key, so the app must SAY so rather than sit blank.
const offline = await page.locator("text=Research couldn't be fetched").count();
check("failure is surfaced, not swallowed", offline > 0);

const detail = await page.locator("text=/No Anthropic API key is configured/").count();
check("failure names the actual cause", detail > 0);

/* ---------- 2. tabs ---------- */
for (const tab of ["Suggested", "Performance", "Portfolio"]) {
  await page.locator(`button:has-text("${tab}")`).first().click();
  await page.waitForTimeout(250);
  check(`tab "${tab}" switches without crashing`, crashes.length === 0, crashes[0] || "");
}

/* ---------- 3. adding a holding ---------- */
await page.locator('button[aria-label="Add a position"]').click();
await page.waitForTimeout(200);
await page.locator('input[placeholder="TICKER"]').fill("TSLA");
await page.locator('button:has-text("Add to portfolio")').click();
await page.waitForTimeout(600);
check("added ticker appears", (await page.locator("text=TSLA").count()) > 0);

/* ---------- 4. persistence across a reload ---------- */
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(800);
check("portfolio survives a reload", (await page.locator("text=TSLA").count()) > 0);

/* ---------- 5. the share link ---------- */
await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
await page.locator('button:has-text("Share this portfolio")').click();
await page.waitForTimeout(400);
check("share confirms", (await page.locator("text=/Share link copied|Copy this link/").count()) > 0);

const shareUrl = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
check("share link carries the portfolio", Boolean(shareUrl && shareUrl.includes("#p=")), shareUrl || "");

/* ---------- 6. opening a shared link in a clean browser ---------- */
if (shareUrl) {
  const fresh = await browser.newContext();
  const p2 = await fresh.newPage();
  p2.on("pageerror", (e) => { crashes.push(`shared: ${e.message}`); errors.push(`shared pageerror: ${e.message}`); });
  await p2.goto(shareUrl, { waitUntil: "networkidle" });
  await p2.waitForTimeout(900);
  check("shared link restores the holdings", (await p2.locator("text=TSLA").count()) > 0);
  check("shared link is announced as shared", (await p2.locator("text=/shared portfolio/").count()) > 0);
  await fresh.close();
}

/* ---------- 6b. a shared link must not overwrite the visitor's own book ---------- */
if (shareUrl) {
  const owner = await browser.newContext();
  const p3 = await owner.newPage();
  p3.on("pageerror", (e) => { crashes.push(`owner: ${e.message}`); });

  // this browser already has a portfolio of its own
  await p3.goto(BASE, { waitUntil: "domcontentloaded" });
  await p3.evaluate(() =>
    localStorage.setItem(
      "afa.portfolio.v1",
      JSON.stringify({ holdings: ["KO", "PEP"], risk: "conservative", horizon: "short" })
    )
  );

  await p3.goto(shareUrl, { waitUntil: "networkidle" });
  await p3.waitForTimeout(700);
  check("shared link is shown over the stored one", (await p3.locator("text=TSLA").count()) > 0);

  // going back to the plain URL must return the visitor's own portfolio
  await p3.goto(BASE, { waitUntil: "networkidle" });
  await p3.waitForTimeout(700);
  const kept = await p3.locator("text=KO").count();
  const leaked = await p3.locator("text=TSLA").count();
  check("visiting a shared link left the stored portfolio intact", kept > 0 && leaked === 0,
        `KO=${kept} TSLA=${leaked}`);

  await owner.close();
}

/* ---------- 7. the bring-your-own-key sheet ---------- */
await page.locator('button:has-text("Use your key")').click();
await page.waitForTimeout(300);
check("key sheet opens", (await page.locator('input[placeholder="sk-ant-..."]').count()) > 0);
check("key sheet warns about local storage", (await page.locator("text=/kept in this browser/").count()) > 0);
await page.locator('input[placeholder="sk-ant-..."]').fill("sk-ant-test-not-a-real-key");
await page.locator('button:has-text("Save")').click();
await page.waitForTimeout(300);
check("key is remembered", (await page.locator('button:has-text("Your key")').count()) > 0);

await page.screenshot({ path: process.env.SMOKE_SCREENSHOT || "smoke.png" });

/* ---------- report ---------- */
console.log("");
if (errors.length) {
  console.log("JS ERRORS:");
  [...new Set(errors)].slice(0, 12).forEach((e) => console.log("  " + e));
} else {
  console.log("No JS errors.");
}

await browser.close();
check("no uncaught JS exceptions anywhere", crashes.length === 0, crashes[0] || "");
console.log(failures.length ? `\n${failures.length} FAILED: ${failures.join("; ")}` : "\nAll checks passed.");
process.exit(failures.length ? 1 : 0);
