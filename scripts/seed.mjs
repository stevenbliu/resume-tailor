// Load an experience bank JSON into a running app (replaces all roles and bullets, merges the profile).
// Usage: node scripts/seed.mjs [data/bank.json] [http://localhost:8787]
import { readFileSync } from "node:fs";

const [file = "data/bank.json", base = "http://localhost:8787"] = process.argv.slice(2);
const bank = JSON.parse(readFileSync(file, "utf8"));
const res = await fetch(`${base}/api/import/commit`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ replace: true, profile: bank.profile, roles: bank.roles }),
});
const out = await res.json();
if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
console.log(`loaded ${out.roles} roles, ${out.bullets} bullets (${(out.usage?.neurons ?? 0).toFixed(1)} neurons)`);
