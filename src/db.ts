import type { Bullet, Job, Profile, Role } from "./types.ts";

const j = <T>(s: unknown, fallback: T): T => {
  try {
    return typeof s === "string" ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;

export function encodeVec(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
}

/** D1 returns BLOBs as number[] (or ArrayBuffer in some runtimes). */
export function decodeVec(raw: unknown): Float32Array | null {
  if (raw == null) return null;
  let bytes: Uint8Array;
  if (raw instanceof ArrayBuffer) bytes = new Uint8Array(raw);
  else if (ArrayBuffer.isView(raw)) bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  else if (Array.isArray(raw)) bytes = Uint8Array.from(raw as number[]);
  else return null;
  const copy = bytes.slice();
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

export async function getProfile(db: D1Database): Promise<Profile> {
  const r = await db.prepare("SELECT * FROM profile WHERE id = 1").first<any>();
  return {
    name: r?.name ?? "",
    email: r?.email ?? "",
    phone: r?.phone ?? "",
    location: r?.location ?? "",
    headline: r?.headline ?? "",
    links: j(r?.links, []),
    skills: j(r?.skills, []),
  };
}

export async function putProfile(db: D1Database, p: Partial<Profile>): Promise<Profile> {
  const cur = await getProfile(db);
  const n = { ...cur, ...p };
  await db
    .prepare("UPDATE profile SET name=?, email=?, phone=?, location=?, headline=?, links=?, skills=? WHERE id = 1")
    .bind(n.name, n.email, n.phone, n.location, n.headline, JSON.stringify(n.links ?? []), JSON.stringify(n.skills ?? []))
    .run();
  return n;
}

const rowToRole = (r: any): Role => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  org: r.org,
  location: r.location,
  start: r.start,
  end: r.end,
  summary: r.summary,
  sort: r.sort,
});

export async function listRoles(db: D1Database): Promise<Role[]> {
  const { results } = await db.prepare("SELECT * FROM roles ORDER BY sort, start DESC").all<any>();
  return results.map(rowToRole);
}

export async function upsertRole(db: D1Database, r: Role): Promise<void> {
  await db
    .prepare(
      `INSERT INTO roles (id, kind, title, org, location, start, end, summary, sort) VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, title=excluded.title, org=excluded.org, location=excluded.location,
       start=excluded.start, end=excluded.end, summary=excluded.summary, sort=excluded.sort`,
    )
    .bind(r.id, r.kind, r.title, r.org, r.location, r.start, r.end, r.summary, r.sort)
    .run();
}

export async function deleteRole(db: D1Database, id: string): Promise<void> {
  await db.batch([db.prepare("DELETE FROM bullets WHERE role_id = ?").bind(id), db.prepare("DELETE FROM roles WHERE id = ?").bind(id)]);
}

export async function listBullets(db: D1Database, withEmbedding: boolean): Promise<Bullet[]> {
  const cols = withEmbedding ? "*" : "id, role_id, text, skills, embed_model";
  const { results } = await db.prepare(`SELECT ${cols} FROM bullets ORDER BY rowid`).all<any>();
  return results.map((r) => ({
    id: r.id,
    role_id: r.role_id,
    text: r.text,
    skills: j(r.skills, []),
    embed_model: r.embed_model ?? null,
    embedding: withEmbedding ? decodeVec(r.embedding) : undefined,
  }));
}

export async function upsertBullets(db: D1Database, bs: (Bullet & { embedding: Float32Array | null; embed_model: string | null })[]): Promise<void> {
  if (!bs.length) return;
  const stmt = db.prepare(
    `INSERT INTO bullets (id, role_id, text, skills, embedding, embed_model, updated_at) VALUES (?,?,?,?,?,?,datetime('now'))
     ON CONFLICT(id) DO UPDATE SET role_id=excluded.role_id, text=excluded.text, skills=excluded.skills,
     embedding=excluded.embedding, embed_model=excluded.embed_model, updated_at=excluded.updated_at`,
  );
  await db.batch(
    bs.map((b) => stmt.bind(b.id, b.role_id, b.text, JSON.stringify(b.skills), b.embedding ? encodeVec(b.embedding) : null, b.embed_model)),
  );
}

export async function deleteBullet(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM bullets WHERE id = ?").bind(id).run();
}

const rowToJob = (r: any): Job => ({
  id: r.id,
  company: r.company,
  title: r.title,
  url: r.url,
  posting: r.posting,
  requirements: j(r.requirements, []),
  status: r.status,
  notes: r.notes,
  motivation: r.motivation ?? "",
  company_info: r.company_info ?? "",
  company_url: r.company_url ?? "",
  sent_resume_id: r.sent_resume_id ?? null,
  sent_letter_id: r.sent_letter_id ?? null,
  applied_at: r.applied_at ?? null,
  created_at: r.created_at,
});

export async function insertJob(db: D1Database, job: Job): Promise<void> {
  await db
    .prepare("INSERT INTO jobs (id, company, title, url, posting, requirements, status, notes, motivation) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(job.id, job.company, job.title, job.url, job.posting, JSON.stringify(job.requirements), job.status, job.notes, job.motivation)
    .run();
}

export async function getJob(db: D1Database, id: string): Promise<Job | null> {
  const r = await db.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first<any>();
  return r ? rowToJob(r) : null;
}

export async function listJobs(db: D1Database): Promise<(Omit<Job, "posting"> & { resumes: number })[]> {
  const { results } = await db
    .prepare(
      `SELECT j.id, j.company, j.title, j.url, j.requirements, j.status, j.notes, j.motivation, j.created_at,
       j.company_url, j.sent_resume_id, j.sent_letter_id, j.applied_at, length(j.company_info) > 0 AS has_company_info,
       (SELECT COUNT(*) FROM resumes r WHERE r.job_id = j.id) AS resumes,
       (SELECT COUNT(*) FROM cover_letters c WHERE c.job_id = j.id) AS letters FROM jobs j ORDER BY j.created_at DESC`,
    )
    .all<any>();
  return results.map((r) => ({ ...rowToJob({ ...r, posting: "", company_info: r.has_company_info ? "…" : "" }), resumes: r.resumes, letters: r.letters }));
}

export type JobPatch = Partial<
  Pick<Job, "status" | "notes" | "motivation" | "company" | "title" | "url" | "requirements" | "company_info" | "company_url" | "sent_resume_id" | "sent_letter_id" | "applied_at">
>;

export async function updateJob(db: D1Database, id: string, p: JobPatch): Promise<Job | null> {
  const cur = await getJob(db, id);
  if (!cur) return null;
  const n = { ...cur, ...p };
  await db
    .prepare(
      "UPDATE jobs SET company=?, title=?, url=?, requirements=?, status=?, notes=?, motivation=?, company_info=?, company_url=?, sent_resume_id=?, sent_letter_id=?, applied_at=? WHERE id=?",
    )
    .bind(n.company, n.title, n.url, JSON.stringify(n.requirements), n.status, n.notes, n.motivation, n.company_info ?? "", n.company_url ?? "", n.sent_resume_id ?? null, n.sent_letter_id ?? null, n.applied_at ?? null, id)
    .run();
  return n;
}

/** One row per job I applied to, with the version of the resume I sent (D26). */
export async function outcomeRows(db: D1Database): Promise<{ status: string; prompt_version: string; mode: string; usage: string; applied_at: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT j.status, j.applied_at, r.prompt_version, r.mode, r.usage FROM jobs j JOIN resumes r ON r.id = j.sent_resume_id
       WHERE j.sent_resume_id IS NOT NULL ORDER BY j.applied_at`,
    )
    .all<any>();
  return results;
}

export async function deleteJob(db: D1Database, id: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM cover_letters WHERE job_id = ?").bind(id),
    db.prepare("DELETE FROM resumes WHERE job_id = ?").bind(id),
    db.prepare("DELETE FROM jobs WHERE id = ?").bind(id),
  ]);
}

export interface LetterRow {
  id: string;
  job_id: string;
  resume_id: string;
  content: unknown;
  flags: unknown;
  model: string;
  prompt_version: string;
  usage: unknown;
  scores?: unknown;
  edited?: string | null;
  created_at?: string;
}

export async function insertLetter(db: D1Database, r: LetterRow): Promise<void> {
  await db
    .prepare("INSERT INTO cover_letters (id, job_id, resume_id, content, flags, model, prompt_version, usage) VALUES (?,?,?,?,?,?,?,?)")
    .bind(r.id, r.job_id, r.resume_id, JSON.stringify(r.content), JSON.stringify(r.flags), r.model, r.prompt_version, JSON.stringify(r.usage))
    .run();
}

export async function getLetter(db: D1Database, id: string): Promise<LetterRow | null> {
  const r = await db.prepare("SELECT * FROM cover_letters WHERE id = ?").bind(id).first<any>();
  return r ? { ...r, content: j(r.content, {}), flags: j(r.flags, []), usage: j(r.usage, {}), scores: j(r.scores, {}) } : null;
}

export async function listLetters(db: D1Database, jobId: string): Promise<Omit<LetterRow, "content">[]> {
  const { results } = await db
    .prepare("SELECT id, job_id, resume_id, flags, model, prompt_version, usage, scores, created_at FROM cover_letters WHERE job_id = ? ORDER BY created_at DESC")
    .bind(jobId)
    .all<any>();
  return results.map((r) => ({ ...r, flags: j(r.flags, []), usage: j(r.usage, {}), scores: j(r.scores, {}) }));
}

export interface ResumeRow {
  id: string;
  job_id: string;
  content: unknown;
  flags: unknown;
  model: string;
  prompt_version: string;
  mode: string;
  usage: unknown;
  scores?: unknown;
  edited?: string | null;
  created_at?: string;
}

export async function insertResume(db: D1Database, r: ResumeRow): Promise<void> {
  await db
    .prepare("INSERT INTO resumes (id, job_id, content, flags, model, prompt_version, mode, usage, scores) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(r.id, r.job_id, JSON.stringify(r.content), JSON.stringify(r.flags), r.model, r.prompt_version, r.mode, JSON.stringify(r.usage), JSON.stringify(r.scores ?? {}))
    .run();
}

export async function getResume(db: D1Database, id: string): Promise<ResumeRow | null> {
  const r = await db.prepare("SELECT * FROM resumes WHERE id = ?").bind(id).first<any>();
  return r ? { ...r, content: j(r.content, {}), flags: j(r.flags, []), usage: j(r.usage, {}), scores: j(r.scores, {}) } : null;
}

export async function listResumes(db: D1Database, jobId: string): Promise<Omit<ResumeRow, "content">[]> {
  const { results } = await db
    .prepare("SELECT id, job_id, flags, model, prompt_version, mode, usage, scores, created_at FROM resumes WHERE job_id = ? ORDER BY created_at DESC")
    .bind(jobId)
    .all<any>();
  return results.map((r) => ({ ...r, flags: j(r.flags, []), usage: j(r.usage, {}), scores: j(r.scores, {}) }));
}

// ---------- quality scores & preferences (DESIGN.md D22) ----------

export async function mergeScores(db: D1Database, table: "resumes" | "cover_letters", id: string, add: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await db.prepare(`SELECT scores FROM ${table} WHERE id = ?`).bind(id).first<{ scores: string }>();
  const scores = { ...j<Record<string, unknown>>(r?.scores, {}), ...add };
  await db.prepare(`UPDATE ${table} SET scores = ? WHERE id = ?`).bind(JSON.stringify(scores), id).run();
  return scores;
}

export async function saveEdited(db: D1Database, table: "resumes" | "cover_letters", id: string, html: string | null): Promise<void> {
  await db.prepare(`UPDATE ${table} SET edited = ? WHERE id = ?`).bind(html, id).run();
}

export interface Preference {
  id: string;
  job_id: string;
  kind: "resume" | "letter";
  a_id: string;
  b_id: string;
  winner: "a" | "b" | "tie";
}

export async function insertPreference(db: D1Database, p: Preference): Promise<void> {
  await db.prepare("INSERT INTO preferences (id, job_id, kind, a_id, b_id, winner) VALUES (?,?,?,?,?,?)").bind(p.id, p.job_id, p.kind, p.a_id, p.b_id, p.winner).run();
}

/** Each pick with both documents' judge "overall" scores, for judge-vs-me agreement. */
export async function preferencesWithScores(db: D1Database): Promise<(Preference & { a_score: number | null; b_score: number | null; a_meta: string; b_meta: string })[]> {
  const { results } = await db
    .prepare(
      `SELECT p.*, COALESCE(ra.scores, la.scores) AS a_scores, COALESCE(rb.scores, lb.scores) AS b_scores,
        COALESCE(ra.prompt_version || ' ' || ra.mode, la.prompt_version) AS a_meta, COALESCE(rb.prompt_version || ' ' || rb.mode, lb.prompt_version) AS b_meta
       FROM preferences p
       LEFT JOIN resumes ra ON ra.id = p.a_id LEFT JOIN resumes rb ON rb.id = p.b_id
       LEFT JOIN cover_letters la ON la.id = p.a_id LEFT JOIN cover_letters lb ON lb.id = p.b_id
       ORDER BY p.created_at`,
    )
    .all<any>();
  const overall = (s: string) => {
    const v = j<any>(s, {})?.judge?.overall;
    return typeof v === "number" ? v : null;
  };
  return results.map((r) => ({ ...r, a_score: overall(r.a_scores), b_score: overall(r.b_scores) }));
}
