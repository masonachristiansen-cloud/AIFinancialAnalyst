/**
 * Verifies the GitHub Pages build: correct base path, no backend calls, and a
 * key prompt on first load.
 *
 *   npm run build:pages
 *   BASE_PATH=/AIFinancialAnalyst/ npx vite preview --port 4173
 *   npm run test:static
 */
import { chromium } from "playwright";
const BASE = process.argv[2] || "http://localhost:4173/AIFinancialAnalyst/";
let failed = 0;
const t = (l, ok, x="") => { console.log(`${ok?"PASS":"FAIL"}  ${l}${x?"  "+x:""}`); if(!ok) failed++; };

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
);
const page = await browser.newPage();
const crashes = [], apiCalls = [];
page.on("pageerror", e => crashes.push(e.message));
page.on("request", r => { if (r.url().includes("/api/analyze")) apiCalls.push(r.url()); });

await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

t("page renders at the project base path", (await page.locator("text=Positions").count()) > 0);
t("no uncaught exceptions", crashes.length === 0, crashes[0] || "");
t("never calls a backend that isn't there", apiCalls.length === 0, `${apiCalls.length} calls`);
t("asks for a key up front", (await page.locator('input[placeholder="sk-ant-..."]').count()) > 0);
t("explains where the key goes", (await page.locator("text=/kept in this browser/").count()) > 0);

await page.screenshot({ path: process.env.STATIC_SCREENSHOT || "static.png" });
await browser.close();
console.log(failed ? `\n${failed} FAILED` : "\nAll checks passed.");
process.exit(failed ? 1 : 0);
