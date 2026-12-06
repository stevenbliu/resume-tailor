// Headless UI checks against the eval server (npm run dev:eval → :8788, isolated DB, fictional bank).
// Uses real Workers AI for the few model calls involved (~10-30 neurons per run).
// Run: node --experimental-strip-types e2e/ui.ts [--only coach,polish,outcomes]
import { readFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:8788";
const CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const only = (process.argv.find((a, i) => process.argv[i - 1] === "--only") ?? "").split(",").filter(Boolean);
const want = (name: string) => !only.length || only.includes(name);

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(BASE + path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(`${method} ${path}: ${data.error ?? res.status}`);
  return data;
}

const results: { name: string; ok: boolean; detail: string }[] = [];
async function check(name: string, fn: () => Promise<string>) {
  if (!want(name)) return;
  const t = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: `${detail} (${Date.now() - t} ms)` });
  } catch (e) {
    results.push({ name, ok: false, detail: (e as Error).message });
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const bank = JSON.parse(readFileSync(new URL("../eval/fixtures/bank.json", import.meta.url), "utf8"));
await api("POST", "/api/import/commit", { replace: true, profile: bank.profile, roles: bank.roles });

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const page: Page = await browser.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

await check("coach", async () => {
  const state = await api("GET", "/api/state");
  const target = "b_m2"; // "Built weekly SQL reports for the planning team" — weak by design
  assert(state.weak?.[target]?.score >= 3, `fixture bullet not weak: ${JSON.stringify(state.weak?.[target])}`);
  await page.goto(BASE + "/");
  await page.click('[data-tab="bank"]');
  const li = page.locator(`[data-bullet="${target}"]`);
  await li.locator("[data-coach]").click();
  const panel = page.locator(`[data-coachfor="${target}"]`);
  await panel.locator("[data-q], .muted:has-text('strong')").first().waitFor({ timeout: 60_000 });
  const inputs = panel.locator("[data-q]");
  const n = await inputs.count();
  assert(n > 0, "coach asked no questions for a weak bullet");
  // Canned answers: one number, one tool; the rest skipped.
  await inputs.nth(0).fill("12 planners used them every Monday");
  if (n > 1) await inputs.nth(1).fill("Postgres and Tableau");
  await panel.locator("[data-coachrewrite]").click();
  await panel.locator(".coach-result .after").waitFor({ timeout: 60_000 });
  const after = (await panel.locator(".coach-result .after").textContent())!.trim();
  const warns = await panel.locator(".flag.warn").count();
  await panel.locator("[data-coachaccept]").click();
  await panel.waitFor({ state: "detached", timeout: 30_000 });
  const saved = (await api("GET", "/api/state")).bullets.find((b: any) => b.id === target);
  assert(saved.text === after, `saved text differs: ${saved.text}`);
  assert(saved.text !== state.bullets.find((b: any) => b.id === target).text, "bullet unchanged");
  return `${n} questions, ${warns} warns, weakness ${state.weak[target].score} → ${(await api("GET", "/api/state")).weak[target].score}: "${after}"`;
});

await browser.close();
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}: ${r.detail}`);
if (pageErrors.length) console.log(`page errors: ${pageErrors.join(" | ")}`);
process.exit(results.every((r) => r.ok) && !pageErrors.length ? 0 : 1);
