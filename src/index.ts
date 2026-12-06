import { Hono } from "hono";
import { AiError, workersAi, type AiClient } from "./ai.ts";
import { CHAT_MODELS, DEFAULT_CONFIG, resolveConfig, type RunConfig } from "./config.ts";
import * as db from "./db.ts";
import { bulletEmbedText, extractRequirements, splitImport, tailor, writeCoverLetter } from "./pipeline.ts";
import type { Bullet, CoverLetter, Role, RoleKind, TailoredResume } from "./types.ts";
import { cleanCompanyUrl, COMPANY_INFO_MAX, fetchCompanyInfo } from "./company.ts";
import { coachQuestions, coachRewrite, weakness, type Answer } from "./coach.ts";
import { bankText, judge, judgePairBothWays, JUDGE_PROMPT_VERSION, keywordCoverage, letterText, outcomeStats, resumeText, summarisePreferences } from "./quality.ts";

type Env = { DB: D1Database; AI: Ai; ASSETS: Fetcher };

const app = new Hono<{ Bindings: Env; Variables: { ai: AiClient } }>();

app.use("/api/*", async (c, next) => {
  c.set("ai", workersAi(c.env.AI));
  await next();
});

app.onError((err, c) => {
  if (err instanceof AiError) {
    if (err.raw) console.error("model raw output:", String(err.raw).slice(0, 3000));
    return c.json({ error: err.message }, 502);
  }
  console.error(err);
  return c.json({ error: (err as Error).message ?? "internal error" }, 500);
});

const KINDS: RoleKind[] = ["job", "project", "education", "other"];
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.slice(0, max) : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x) => x.slice(0, 200)) : []);

function cleanRole(raw: any, id?: string): Role {
  return {
    id: id ?? (typeof raw.id === "string" && raw.id ? raw.id : db.newId("r")),
    kind: KINDS.includes(raw.kind) ? raw.kind : "job",
    title: str(raw.title, 200),
    org: str(raw.org, 200),
    location: str(raw.location, 200),
    start: str(raw.start, 20),
    end: str(raw.end, 20),
    summary: str(raw.summary, 1000),
    sort: Number.isFinite(raw.sort) ? raw.sort : 0,
  };
}

async function embedAndSave(c: { env: Env; get: (k: "ai") => AiClient }, cfg: RunConfig, bullets: Bullet[]) {
  const roles = new Map((await db.listRoles(c.env.DB)).map((r) => [r.id, r]));
  const { vectors, usage } = await c.get("ai").embed(cfg.embedModel, bullets.map((b) => bulletEmbedText(b, roles.get(b.role_id))));
  await db.upsertBullets(
    c.env.DB,
    bullets.map((b, i) => ({ ...b, embedding: vectors[i], embed_model: cfg.embedModel })),
  );
  return usage;
}

app.get("/api/config", (c) => c.json({ defaults: DEFAULT_CONFIG, chatModels: CHAT_MODELS }));

app.get("/api/state", async (c) => {
  const [profile, roles, bullets] = await Promise.all([db.getProfile(c.env.DB), db.listRoles(c.env.DB), db.listBullets(c.env.DB, false)]);
  const weak: Record<string, ReturnType<typeof weakness>> = {};
  for (const b of bullets) weak[b.id] = weakness(b);
  return c.json({ profile, roles, bullets, weak });
});

app.put("/api/profile", async (c) => {
  const b = await c.req.json<any>();
  const p = await db.putProfile(c.env.DB, {
    name: str(b.name, 200),
    email: str(b.email, 200),
    phone: str(b.phone, 50),
    location: str(b.location, 200),
    headline: str(b.headline, 300),
    links: strs(b.links),
    skills: strs(b.skills),
  });
  return c.json(p);
});

app.put("/api/roles/:id", async (c) => {
  const role = cleanRole(await c.req.json(), c.req.param("id"));
  if (!role.title) return c.json({ error: "title required" }, 400);
  await db.upsertRole(c.env.DB, role);
  return c.json(role);
});

app.delete("/api/roles/:id", async (c) => {
  await db.deleteRole(c.env.DB, c.req.param("id"));
  return c.json({ ok: true });
});

app.put("/api/bullets/:id", async (c) => {
  const b = await c.req.json<any>();
  const bullet: Bullet = { id: c.req.param("id"), role_id: str(b.role_id, 50), text: str(b.text, 1000).trim(), skills: strs(b.skills) };
  if (!bullet.role_id || !bullet.text) return c.json({ error: "role_id and text required" }, 400);
  const usage = await embedAndSave(c, DEFAULT_CONFIG, [bullet]);
  return c.json({ bullet, usage });
});

// Experience coach (D24): questions → my answers → grounded rewrite. Nothing is saved until I accept
// (the UI then PUTs the bullet like any edit).
async function bulletAndRole(c: { env: Env }, id: string) {
  const [bullets, roles] = await Promise.all([db.listBullets(c.env.DB, false), db.listRoles(c.env.DB)]);
  const bullet = bullets.find((b) => b.id === id);
  return { bullet, role: bullet ? roles.find((r) => r.id === bullet.role_id) : undefined };
}

app.post("/api/bullets/:id/coach/questions", async (c) => {
  const { bullet, role } = await bulletAndRole(c, c.req.param("id"));
  if (!bullet) return c.json({ error: "bullet not found (save it first)" }, 404);
  const out = await coachQuestions(c.get("ai"), DEFAULT_CONFIG, bullet, role);
  return c.json({ ...out, weakness: weakness(bullet) });
});

app.post("/api/bullets/:id/coach/rewrite", async (c) => {
  const { bullet, role } = await bulletAndRole(c, c.req.param("id"));
  if (!bullet) return c.json({ error: "bullet not found" }, 404);
  const body = await c.req.json<any>().catch(() => ({}));
  const answers: Answer[] = (Array.isArray(body.answers) ? body.answers : [])
    .slice(0, 5)
    .map((a: any) => ({ question: str(a?.question, 300), answer: str(a?.answer, 600) }));
  const out = await coachRewrite(c.get("ai"), DEFAULT_CONFIG, bullet, role, answers);
  return c.json({ ...out, before: bullet.text, weakness_after: weakness({ ...bullet, text: out.text, skills: out.skills }) });
});

app.delete("/api/bullets/:id", async (c) => {
  await db.deleteBullet(c.env.DB, c.req.param("id"));
  return c.json({ ok: true });
});

app.post("/api/import/split", async (c) => {
  const b = await c.req.json<any>();
  const text = str(b.text, 60000);
  if (text.trim().length < 20) return c.json({ error: "paste some text first" }, 400);
  const r = await splitImport(c.get("ai"), text, resolveConfig(b.config));
  return c.json(r);
});

/** Save reviewed roles + bullets (from split, or a fixture). Embeds every bullet. */
app.post("/api/import/commit", async (c) => {
  const b = await c.req.json<any>();
  const cfg = resolveConfig(b.config);
  if (b.replace === true) await c.env.DB.batch([c.env.DB.prepare("DELETE FROM bullets"), c.env.DB.prepare("DELETE FROM roles")]);
  if (b.profile && typeof b.profile === "object") {
    const cur = await db.getProfile(c.env.DB);
    const p = b.profile;
    await db.putProfile(c.env.DB, {
      name: str(p.name, 200) || cur.name,
      email: str(p.email, 200) || cur.email,
      phone: str(p.phone, 50) || cur.phone,
      location: str(p.location, 200) || cur.location,
      headline: str(p.headline, 300) || cur.headline,
      links: [...new Set([...cur.links, ...strs(p.links)])],
      skills: [...new Set([...cur.skills, ...strs(p.skills)])],
    });
  }
  const bullets: Bullet[] = [];
  const existing = await db.listRoles(c.env.DB);
  let sort = existing.length;
  for (const raw of Array.isArray(b.roles) ? b.roles : []) {
    const role = cleanRole({ ...raw, sort: Number.isFinite(raw.sort) ? raw.sort : sort++ });
    if (!role.title) continue;
    await db.upsertRole(c.env.DB, role);
    for (const rb of Array.isArray(raw.bullets) ? raw.bullets : []) {
      const text = str(rb.text, 1000).trim();
      if (text) bullets.push({ id: typeof rb.id === "string" && rb.id ? rb.id : db.newId("b"), role_id: role.id, text, skills: strs(rb.skills) });
    }
  }
  const usage = bullets.length ? await embedAndSave(c, cfg, bullets) : null;
  return c.json({ roles: (await db.listRoles(c.env.DB)).length, bullets: bullets.length, usage });
});

app.post("/api/reembed", async (c) => {
  const bullets = await db.listBullets(c.env.DB, false);
  const usage = bullets.length ? await embedAndSave(c, DEFAULT_CONFIG, bullets) : null;
  return c.json({ bullets: bullets.length, usage });
});

app.get("/api/jobs", async (c) => c.json(await db.listJobs(c.env.DB)));

app.post("/api/jobs", async (c) => {
  const b = await c.req.json<any>();
  const posting = str(b.posting, 40000).trim();
  if (posting.length < 40) return c.json({ error: "paste the job posting text" }, 400);
  const cfg = resolveConfig(b.config);
  const { data, usage } = await extractRequirements(c.get("ai"), posting, cfg);
  const job = {
    id: db.newId("j"),
    company: data.company,
    title: data.title,
    url: str(b.url, 1000),
    posting,
    requirements: data.requirements,
    status: "saved",
    notes: "",
    motivation: "",
  };
  await db.insertJob(c.env.DB, job);
  return c.json({ job, usage });
});

app.get("/api/jobs/:id", async (c) => {
  const job = await db.getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "not found" }, 404);
  const [resumes, letters] = await Promise.all([db.listResumes(c.env.DB, job.id), db.listLetters(c.env.DB, job.id)]);
  return c.json({ job, resumes, letters });
});

app.patch("/api/jobs/:id", async (c) => {
  const id = c.req.param("id");
  const b = await c.req.json<any>();
  const p: db.JobPatch = {};
  for (const k of ["status", "notes", "motivation", "company", "title", "url", "company_url"] as const) if (typeof b[k] === "string") p[k] = str(b[k], 5000);
  if (typeof b.company_info === "string") p.company_info = str(b.company_info, COMPANY_INFO_MAX);
  // Outcome tracking (D26): the first move to "applied" records what I sent (latest versions unless I pick).
  if (p.status === "applied") {
    const cur = await db.getJob(c.env.DB, id);
    if (cur && !cur.applied_at) {
      const [resumes, letters] = await Promise.all([db.listResumes(c.env.DB, id), db.listLetters(c.env.DB, id)]);
      const pick = (want: unknown, rows: { id: string }[]) => (typeof want === "string" && rows.some((r) => r.id === want) ? want : (rows[0]?.id ?? null));
      p.sent_resume_id = pick(b.sent_resume_id, resumes);
      p.sent_letter_id = pick(b.sent_letter_id, letters);
      p.applied_at = new Date().toISOString();
    }
  }
  for (const k of ["sent_resume_id", "sent_letter_id"] as const) if (typeof b[k] === "string" && p.status !== "applied") p[k] = str(b[k], 50);
  const job = await db.updateJob(c.env.DB, id, p);
  if (!job) return c.json({ error: "not found" }, 404);
  const { posting: _p, ...rest } = job;
  return c.json({ ok: true, job: rest });
});

/** Fetch a company page into the job's company info (D25). The text is third-party data. */
app.post("/api/jobs/:id/company", async (c) => {
  const id = c.req.param("id");
  const b = await c.req.json<any>().catch(() => ({}));
  const url = cleanCompanyUrl(str(b.url, 1000));
  if (!url) return c.json({ error: "give an http(s) URL" }, 400);
  let text: string;
  try {
    text = await fetchCompanyInfo(url);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
  const job = await db.updateJob(c.env.DB, id, { company_info: text, company_url: url.toString() });
  if (!job) return c.json({ error: "not found" }, 404);
  return c.json({ company_info: text, company_url: url.toString() });
});

/** Callback rate by resume version for the jobs I applied to (D26). */
app.get("/api/stats", async (c) => c.json(outcomeStats(await db.outcomeRows(c.env.DB))));

app.delete("/api/jobs/:id", async (c) => {
  await db.deleteJob(c.env.DB, c.req.param("id"));
  return c.json({ ok: true });
});

app.post("/api/jobs/:id/tailor", async (c) => {
  const job = await db.getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "not found" }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  const cfg = resolveConfig(b?.config);
  const [profile, roles, bullets] = await Promise.all([db.getProfile(c.env.DB), db.listRoles(c.env.DB), db.listBullets(c.env.DB, cfg.mode === "retrieve")]);
  if (!bullets.length) return c.json({ error: "your experience bank is empty" }, 400);
  const out = await tailor(c.get("ai"), { profile, roles, bullets, requirements: job.requirements, company: job.company, title: job.title }, cfg);
  const id = db.newId("cv");
  await db.insertResume(c.env.DB, {
    id,
    job_id: job.id,
    content: out.resume,
    flags: out.flags,
    model: out.model,
    prompt_version: out.prompt_version,
    mode: out.mode,
    usage: { ...out.usage, stats: out.stats, candidates: out.candidates.length, passes: out.passes, critique: out.critique },
    scores: { coverage: out.coverage },
  });
  return c.json({ id, ...out });
});

/** Rubric judge (+ keyword coverage) for a saved resume or letter (DESIGN.md D22). */
app.post("/api/:kind{resumes|cover-letters}/:id/score", async (c) => {
  const kind = c.req.param("kind") === "resumes" ? "resume" : "letter";
  const b = await c.req.json<any>().catch(() => ({}));
  const cfg = resolveConfig(b?.config);
  const row = kind === "resume" ? await db.getResume(c.env.DB, c.req.param("id")) : await db.getLetter(c.env.DB, c.req.param("id"));
  if (!row) return c.json({ error: "not found" }, 404);
  const job = await db.getJob(c.env.DB, row.job_id);
  if (!job) return c.json({ error: "job not found" }, 404);
  const [profile, roles, bullets] = await Promise.all([db.getProfile(c.env.DB), db.listRoles(c.env.DB), db.listBullets(c.env.DB, false)]);
  const text = kind === "resume" ? resumeText(row.content as TailoredResume, roles, profile) : letterText(row.content as CoverLetter);
  const coverage = keywordCoverage(job.requirements, bankText(profile, roles, bullets), text);
  const { scores, usage } = await judge(c.get("ai"), cfg.judgeModel, kind, job, text);
  const saved = await db.mergeScores(c.env.DB, kind === "resume" ? "resumes" : "cover_letters", row.id, {
    coverage,
    judge: scores,
    judge_model: cfg.judgeModel,
    judge_version: JUDGE_PROMPT_VERSION,
  });
  return c.json({ scores: saved, usage });
});

/** Head-to-head judge of two versions for the same job, both orders (x = a_id, y = b_id). */
app.post("/api/judge-pair", async (c) => {
  const b = await c.req.json<any>();
  const kind = b.kind === "letter" ? "letter" : "resume";
  const cfg = resolveConfig(b.config);
  const get = (id: string) => (kind === "resume" ? db.getResume(c.env.DB, id) : db.getLetter(c.env.DB, id));
  const [x, y] = await Promise.all([get(str(b.a_id, 50)), get(str(b.b_id, 50))]);
  if (!x || !y || x.job_id !== y.job_id) return c.json({ error: "need two versions of the same job" }, 400);
  const [job, profile, roles] = await Promise.all([db.getJob(c.env.DB, x.job_id), db.getProfile(c.env.DB), db.listRoles(c.env.DB)]);
  if (!job) return c.json({ error: "job not found" }, 404);
  const text = (row: { content: unknown }) => (kind === "resume" ? resumeText(row.content as TailoredResume, roles, profile) : letterText(row.content as CoverLetter));
  const r = await judgePairBothWays(c.get("ai"), cfg.judgeModel, kind, job, text(x), text(y));
  return c.json({ winner: r.result === "x" ? "a" : r.result === "y" ? "b" : "tie", reasons: r.reasons, usage: r.usage });
});

app.post("/api/preferences", async (c) => {
  const b = await c.req.json<any>();
  if (!["a", "b", "tie"].includes(b.winner) || typeof b.a_id !== "string" || typeof b.b_id !== "string") return c.json({ error: "bad pick" }, 400);
  await db.insertPreference(c.env.DB, { id: db.newId("p"), job_id: str(b.job_id, 50), kind: b.kind === "letter" ? "letter" : "resume", a_id: b.a_id, b_id: b.b_id, winner: b.winner });
  return c.json({ ok: true });
});

/** How often the judge agrees with my picks, and how each version fares (DESIGN.md D22). */
app.get("/api/preferences/summary", async (c) => c.json(summarisePreferences(await db.preferencesWithScores(c.env.DB))));

/** Cover letter from the job's latest (or chosen) resume; its source bullets are the only facts. */
app.post("/api/jobs/:id/cover-letter", async (c) => {
  const job = await db.getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "not found" }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  if (typeof b?.motivation === "string") {
    job.motivation = str(b.motivation, 3000);
    await db.updateJob(c.env.DB, job.id, { motivation: job.motivation });
  }
  const resumeId = typeof b?.resume_id === "string" ? b.resume_id : (await db.listResumes(c.env.DB, job.id))[0]?.id;
  const resume = resumeId ? await db.getResume(c.env.DB, resumeId) : null;
  if (!resume || resume.job_id !== job.id) return c.json({ error: "tailor a resume for this job first" }, 400);
  const ids = new Set(((resume.content as any).sections ?? []).flatMap((s: any) => s.bullets.map((x: any) => x.source_id)));
  const [profile, roles, bullets] = await Promise.all([db.getProfile(c.env.DB), db.listRoles(c.env.DB), db.listBullets(c.env.DB, false)]);
  const sources = bullets.filter((x) => ids.has(x.id));
  if (!sources.length) return c.json({ error: "that resume has no bullets to draw on" }, 400);
  const out = await writeCoverLetter(
    c.get("ai"),
    { profile, roles, sources, requirements: job.requirements, posting: job.posting, company: job.company, title: job.title, motivation: job.motivation, companyInfo: job.company_info },
    resolveConfig(b?.config),
  );
  const id = db.newId("cl");
  await db.insertLetter(c.env.DB, {
    id,
    job_id: job.id,
    resume_id: resume.id,
    content: out.letter,
    flags: out.flags,
    model: out.model,
    prompt_version: out.prompt_version,
    usage: { ...out.usage, stats: out.stats },
  });
  return c.json({ id, ...out });
});

app.get("/api/cover-letters/:id", async (c) => {
  const l = await db.getLetter(c.env.DB, c.req.param("id"));
  if (!l) return c.json({ error: "not found" }, 404);
  const [profile, job] = await Promise.all([db.getProfile(c.env.DB), db.getJob(c.env.DB, l.job_id)]);
  return c.json({ letter: l, profile, job: job && { id: job.id, company: job.company, title: job.title } });
});

app.get("/api/resumes/:id", async (c) => {
  const r = await db.getResume(c.env.DB, c.req.param("id"));
  if (!r) return c.json({ error: "not found" }, 404);
  const [profile, roles, job] = await Promise.all([db.getProfile(c.env.DB), db.listRoles(c.env.DB), db.getJob(c.env.DB, r.job_id)]);
  return c.json({ resume: r, profile, roles, job: job && { id: job.id, company: job.company, title: job.title, requirements: job.requirements } });
});

app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

export default app;
