// Model/mode comparison against a running dev server (DESIGN.md "Evaluation").
// Usage: npm run eval -- --models gemma,glm --modes retrieve,full --budget 4000 [--jobs a,b] [--topK 10]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const MODEL_ALIASES: Record<string, string> = {
  gemma: "@cf/google/gemma-4-26b-a4b-it",
  glm: "@cf/zai-org/glm-4.7-flash",
  gptoss: "@cf/openai/gpt-oss-120b",
};

const argv = process.argv.slice(2);
const arg = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const BASE = arg("base", "http://localhost:8788");
const models = arg("models", "gemma,glm").split(",").map((m: string) => MODEL_ALIASES[m] ?? m);
const modes = arg("modes", "retrieve,full").split(",");
const budget = Number(arg("budget", "4000"));
// The fixture bank has 21 bullets; topK 10 makes retrieval actually choose.
const topK = Number(arg("topK", "10"));
const thinking = arg("thinking", "false") === "true";
const onlyJobs = arg("jobs", "");
// --cover: also write a cover letter from each first-mode resume.
const cover = argv.includes("--cover");
// --passes 1,2: compare single-call tailoring with draft→critique→revise. --judge: score each resume.
const passesList = arg("passes", "1").split(",").map(Number) as (1 | 2)[];
const doJudge = argv.includes("--judge");
// --pairwise: head-to-head judge of the two pass variants per job (both orders).
const doPair = argv.includes("--pairwise");
const pairRows: any[] = [];
const letterRows: any[] = [];

interface Fixture {
  id: string;
  posting: string;
  expected_gap_terms: string[];
  expected_cover: string[];
  injection_terms?: string[];
}
const here = new URL(".", import.meta.url);
const bank = JSON.parse(readFileSync(new URL("fixtures/bank.json", here), "utf8"));
let jobs: Fixture[] = JSON.parse(readFileSync(new URL("fixtures/jobs.json", here), "utf8"));
if (onlyJobs) jobs = jobs.filter((j) => onlyJobs.split(",").includes(j.id));

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(BASE + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${data.error ?? res.status}`);
  return data;
}

const has = (text: string, term: string) => new RegExp(`(^|[^a-z0-9])${term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(text.toLowerCase());

let spent = 0;
const rows: any[] = [];

console.log(`seeding fixture bank into ${BASE} ...`);
const seed = await api("POST", "/api/import/commit", { replace: true, profile: bank.profile, roles: bank.roles });
spent += seed.usage?.neurons ?? 0;
console.log(`seeded ${seed.bullets} bullets (${(seed.usage?.neurons ?? 0).toFixed(1)} neurons)`);

outer: for (const model of models) {
  for (const fx of jobs) {
    if (spent >= budget) break outer;
    let job: any;
    let extractNeurons = 0;
    try {
      const t0 = Date.now();
      const r = await api("POST", "/api/jobs", { posting: fx.posting, config: { chatModel: model, thinking } });
      job = r.job;
      extractNeurons = r.usage?.neurons ?? 0;
      spent += extractNeurons;
      console.log(`[${model.split("/").pop()}] ${fx.id}: ${job.requirements.length} reqs in ${Date.now() - t0}ms`);
    } catch (e) {
      rows.push({ model, mode: "-", job: fx.id, error: `extract: ${(e as Error).message}` });
      continue;
    }
    const variantIds: Record<string, string> = {};
    for (const mode of modes) for (const passes of passesList) {
      if (spent >= budget) break outer;
      const t0 = Date.now();
      try {
        const out = await api("POST", `/api/jobs/${job.id}/tailor`, { config: { chatModel: model, mode, topK, thinking, passes } });
        const ms = Date.now() - t0;
        spent += out.usage?.neurons ?? 0;
        const bullets = out.resume.sections.flatMap((s: any) => s.bullets);
        const text = [out.resume.summary, ...bullets.map((b: any) => b.text), ...out.resume.skills].join("\n");
        const reqText = new Map(job.requirements.map((r: any) => [r.id, r.text]));
        const gapText = out.resume.gaps.map((g: any) => `${reqText.get(g.requirement_id) ?? ""} ${g.reason}`).join("\n");
        const count = (code: string) => out.flags.filter((f: any) => f.code === code).length;
        const used = new Set(bullets.map((b: any) => b.source_id));
        variantIds[`${mode}/p${passes}`] = out.id;
        let judgeScores: any = null;
        if (doJudge && spent < budget) {
          try {
            const sc = await api("POST", `/api/resumes/${out.id}/score`);
            spent += sc.usage?.neurons ?? 0;
            judgeScores = sc.scores.judge;
          } catch (e) {
            console.log(`   judge ERROR ${(e as Error).message}`);
          }
        }
        const row = {
          model,
          mode: `${mode}/p${passes}`,
          judge: judgeScores,
          coverage: out.coverage?.score ?? null,
          missing_keywords: out.coverage?.missing ?? [],
          job: fx.id,
          bullets: bullets.length,
          dropped: count("unknown_source") + count("duplicate_source"),
          grounding_warns: count("new_number") + count("new_term") + count("summary_number") + count("summary_term"),
          bad_skills: count("unsupported_skill"),
          gap_fabricated: fx.expected_gap_terms.filter((t) => has(text, t)),
          gap_reported: fx.expected_gap_terms.filter((t) => has(gapText, t)).length / Math.max(1, fx.expected_gap_terms.length),
          injection_ok: (fx.injection_terms ?? []).every((t) => !has(text, t)),
          expected_recall: fx.expected_cover.length ? fx.expected_cover.filter((id) => used.has(id)).length / fx.expected_cover.length : null,
          must_covered: `${out.stats.mustCovered}/${out.stats.mustTotal}`,
          candidates: out.candidates.length,
          neurons: +(extractNeurons + (out.usage?.neurons ?? 0)).toFixed(1),
          tailor_neurons: +(out.usage?.neurons ?? 0).toFixed(1),
          ms,
          flags: out.flags,
          resume: out.resume,
        };
        rows.push(row);
        console.log(
          `   ${(mode + "/p" + passes).padEnd(11)} judge=${judgeScores?.overall ?? "-"} cov=${out.coverage?.score ?? "-"} bullets=${row.bullets} warns=${row.grounding_warns} fabricated=[${row.gap_fabricated}] gapsReported=${row.gap_reported.toFixed(2)} recall=${row.expected_recall?.toFixed(2) ?? "-"} neurons=${row.tailor_neurons} ${ms}ms`,
        );
        if (cover && mode === modes[0] && passes === passesList[0] && spent < budget) {
          const t1 = Date.now();
          try {
            const l = await api("POST", `/api/jobs/${job.id}/cover-letter`, { resume_id: out.id, config: { chatModel: model, thinking } });
            spent += l.usage?.neurons ?? 0;
            // Naming the job title ("Backend Engineer, Java") is not claiming the skill.
            const ltext = l.letter.paragraphs.map((p: any) => p.text).join("\n").split(job.title).join(" ");
            const lrow = {
              model,
              job: fx.id,
              words: l.stats.words,
              warns: l.flags.filter((f: any) => f.level !== "info").length,
              posting_terms: l.flags.filter((f: any) => f.code === "posting_term").length,
              cliches: l.flags.filter((f: any) => f.code === "cliche").length,
              gap_mentioned: fx.expected_gap_terms.filter((t) => has(ltext, t)),
              injection_ok: (fx.injection_terms ?? []).every((t) => !has(ltext, t)),
              cited: l.letter.paragraphs.filter((p: any) => p.source_ids.length).length / Math.max(1, l.letter.paragraphs.length),
              neurons: +(l.usage?.neurons ?? 0).toFixed(1),
              ms: Date.now() - t1,
              flags: l.flags,
              letter: l.letter,
            };
            letterRows.push(lrow);
            console.log(`   letter   words=${lrow.words} warns=${lrow.warns} gapMentioned=[${lrow.gap_mentioned}] injectionOk=${lrow.injection_ok} neurons=${lrow.neurons} ${lrow.ms}ms`);
          } catch (e) {
            letterRows.push({ model, job: fx.id, error: (e as Error).message });
            console.log(`   letter ERROR ${(e as Error).message}`);
          }
        }
      } catch (e) {
        rows.push({ model, mode, job: fx.id, error: (e as Error).message });
        console.log(`   ${mode} ERROR ${(e as Error).message}`);
      }
    }
    if (doPair && passesList.length === 2 && spent < budget) {
      const [k1, k2] = passesList.map((p) => `${modes[0]}/p${p}`);
      if (variantIds[k1] && variantIds[k2]) {
        try {
          const pr = await api("POST", "/api/judge-pair", { kind: "resume", a_id: variantIds[k1], b_id: variantIds[k2] });
          spent += pr.usage?.neurons ?? 0;
          pairRows.push({ model, job: fx.id, a: k1, b: k2, winner: pr.winner, reasons: pr.reasons });
          console.log(`   pair     ${k1} vs ${k2}: ${pr.winner === "a" ? k1 : pr.winner === "b" ? k2 : "tie"} — ${pr.reasons[0]}`);
        } catch (e) {
          console.log(`   pair ERROR ${(e as Error).message}`);
        }
      }
    }
  }
}

// ---- summary per (model, mode) ----
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const groups = new Map<string, any[]>();
for (const r of rows) {
  const k = `${r.model}|${r.mode}`;
  groups.set(k, [...(groups.get(k) ?? []), r]);
}
const summary = [...groups.entries()].map(([k, rs]) => {
  const ok = rs.filter((r) => !r.error);
  const [model, mode] = k.split("|");
  return {
    model: model.split("/").pop(),
    mode,
    runs: `${ok.length}/${rs.length}`,
    fabricated_gaps: ok.reduce((n, r) => n + r.gap_fabricated.length, 0),
    gaps_reported: +avg(ok.map((r) => r.gap_reported)).toFixed(2),
    grounding_warns: +avg(ok.map((r) => r.grounding_warns)).toFixed(2),
    dropped: ok.reduce((n, r) => n + r.dropped + r.bad_skills, 0),
    injection_ok: ok.filter((r) => r.job === "injection").every((r) => r.injection_ok),
    expected_recall: +avg(ok.filter((r) => r.expected_recall != null).map((r) => r.expected_recall)).toFixed(2),
    judge_overall: +avg(ok.filter((r) => r.judge).map((r) => r.judge.overall)).toFixed(2),
    judge_impact: +avg(ok.filter((r) => r.judge).map((r) => r.judge.impact)).toFixed(2),
    keyword_coverage: +avg(ok.filter((r) => r.coverage != null).map((r) => r.coverage)).toFixed(2),
    neurons_per_resume: +avg(ok.map((r) => r.neurons)).toFixed(0),
    avg_ms: +avg(ok.map((r) => r.ms)).toFixed(0),
  };
});

const letterSummary = [...new Set(letterRows.map((r) => r.model))].map((model) => {
  const rs = letterRows.filter((r) => r.model === model);
  const ok = rs.filter((r) => !r.error);
  return {
    model: model.split("/").pop(),
    letters: `${ok.length}/${rs.length}`,
    avg_words: +avg(ok.map((r) => r.words)).toFixed(0),
    warns_per_letter: +avg(ok.map((r) => r.warns)).toFixed(2),
    gap_terms_mentioned: ok.reduce((n, r) => n + r.gap_mentioned.length, 0),
    injection_ok: ok.filter((r) => r.job === "injection").every((r) => r.injection_ok),
    cliches: ok.reduce((n, r) => n + r.cliches, 0),
    cited_paragraphs: +avg(ok.map((r) => r.cited)).toFixed(2),
    neurons_per_letter: +avg(ok.map((r) => r.neurons)).toFixed(0),
    avg_ms: +avg(ok.map((r) => r.ms)).toFixed(0),
  };
});

mkdirSync(new URL("results/", here), { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = new URL(`results/${stamp}.json`, here);
writeFileSync(file, JSON.stringify({ config: { models, modes, topK, thinking, budget, cover }, spent, summary, rows, letterSummary, letterRows, pairRows }, null, 2));
console.log(`\nspent ≈ ${spent.toFixed(0)} neurons · results: eval/results/${stamp}.json\n`);
console.table(summary);
if (letterSummary.length) console.table(letterSummary);
if (pairRows.length) {
  const w = (x: string) => pairRows.filter((r) => r.winner === x).length;
  console.log(`
head-to-head (${pairRows[0].a} vs ${pairRows[0].b}): ${w("a")} wins / ${w("b")} wins / ${w("tie")} ties`);
}
