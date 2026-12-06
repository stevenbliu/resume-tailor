// Quality scoring (DESIGN.md D22): deterministic keyword coverage + rubric judge.
import { z } from "zod";
import type { AiClient } from "./ai.ts";
import type { Bullet, CoverLetter, Profile, Requirement, Role, TailoredResume, Usage } from "./types.ts";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole-term, case-insensitive match that respects tech punctuation (C++, Node.js). */
export function hasTerm(text: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  return new RegExp(`(^|[^a-z0-9+#])${esc(t)}($|[^a-z0-9+#])`).test(text.toLowerCase());
}

export interface KeywordCoverage {
  /** Posting keywords that appear somewhere in my bank. */
  available: string[];
  /** …of those, the ones the resume uses. */
  used: string[];
  /** In my bank but left out of the resume: the actionable list. */
  missing: string[];
  /** Asked for, but nowhere in my bank (honest gaps). */
  absent: string[];
  /** used / available (1 when nothing is available). */
  score: number;
}

export function keywordCoverage(requirements: Requirement[], bankText: string, docText: string): KeywordCoverage {
  const kws = [...new Map(requirements.flatMap((r) => r.keywords).map((k) => [k.trim().toLowerCase(), k.trim()])).values()].filter(Boolean);
  const available = kws.filter((k) => hasTerm(bankText, k));
  const used = available.filter((k) => hasTerm(docText, k));
  return {
    available,
    used,
    missing: available.filter((k) => !used.includes(k)),
    absent: kws.filter((k) => !available.includes(k)),
    score: available.length ? +(used.length / available.length).toFixed(2) : 1,
  };
}

export function bankText(profile: Profile, roles: Role[], bullets: Bullet[]): string {
  return [profile.skills.join(", "), profile.headline, ...roles.map((r) => `${r.title} ${r.org}`), ...bullets.map((b) => `${b.text} ${b.skills.join(" ")}`)].join("\n");
}

/** Plain-text rendering used for coverage, judging and comparisons. */
export function resumeText(content: TailoredResume, roles: Role[], profile: Profile): string {
  const byRole = new Map(content.sections.map((s) => [s.role_id, s.bullets]));
  const lines = [profile.name, profile.headline, "", content.summary, ""];
  for (const r of roles) {
    const bs = byRole.get(r.id);
    if (!bs && r.kind !== "job" && r.kind !== "education") continue;
    lines.push(`${r.title}, ${r.org} (${r.start} - ${r.end})`);
    for (const b of bs ?? []) lines.push(`- ${b.text}`);
  }
  lines.push("", `Skills: ${content.skills.join(", ")}`);
  return lines.join("\n");
}

export function letterText(letter: CoverLetter): string {
  return [letter.greeting, ...letter.paragraphs.map((p) => p.text), letter.closing].join("\n\n");
}

export const JudgeSchema = z.object({
  relevance: z.number().int().min(1).max(5),
  impact: z.number().int().min(1).max(5),
  specificity: z.number().int().min(1).max(5),
  clarity: z.number().int().min(1).max(5),
  keyword_fit: z.number().int().min(1).max(5),
  overall: z.number().int().min(1).max(10),
  top_issues: z.array(z.string()).max(3),
});
export type JudgeScores = z.infer<typeof JudgeSchema>;

export const JUDGE_PROMPT_VERSION = "2026-12-06.1";

const JUDGE_SYSTEM = (kind: "resume" | "letter") => `You are an experienced technical recruiter scoring a ${kind === "resume" ? "resume" : "cover letter"} against a job.
Score strictly; most documents are average (3/5, 5-6/10). Reserve 5/5 and 9-10/10 for exceptional work.
- relevance: does it foreground the experience this job asks for?
- impact: are results and outcomes clear (what changed, by how much), not just duties?
- specificity: concrete systems, scale, tools, numbers rather than generic claims?
- clarity: concise, scannable, active voice, no filler or clichés?
- keyword_fit: does it use the job's own terms where the candidate genuinely has them?
- overall: would you advance this candidate to a phone screen based on this ${kind}? 1-10.
- top_issues: up to 3 specific, actionable improvements (quote the weak phrase).
Judge only what is written. Do not reward claims you cannot see supported by specifics.`;

export async function judge(
  ai: AiClient,
  model: string,
  kind: "resume" | "letter",
  job: { title: string; company: string; requirements: Requirement[] },
  text: string,
): Promise<{ scores: JudgeScores; usage: Usage }> {
  const reqs = job.requirements.map((r) => `- [${r.kind}] ${r.text}`).join("\n");
  const r = await ai.chat({
    model,
    system: JUDGE_SYSTEM(kind),
    user: `Job: ${job.title} at ${job.company}\n<requirements>\n${reqs}\n</requirements>\n\n<${kind}>\n${text}\n</${kind}>`,
    schema: JudgeSchema,
    temperature: 0,
    maxTokens: 1500,
    thinking: false,
  });
  return { scores: r.data, usage: r.usage };
}

export interface PickRow {
  winner: "a" | "b" | "tie";
  a_score: number | null;
  b_score: number | null;
  a_meta: string;
  b_meta: string;
}

/** Judge agreement with my picks (ties and unscored pairs excluded) and win rates per version. */
export function summarisePreferences(rows: PickRow[]) {
  let agree = 0;
  let comparable = 0;
  const versions = new Map<string, { wins: number; losses: number; ties: number }>();
  const bump = (k: string, f: "wins" | "losses" | "ties") => {
    const v = versions.get(k) ?? { wins: 0, losses: 0, ties: 0 };
    v[f]++;
    versions.set(k, v);
  };
  for (const r of rows) {
    if (r.winner === "tie") {
      bump(r.a_meta, "ties");
      bump(r.b_meta, "ties");
    } else {
      bump(r.winner === "a" ? r.a_meta : r.b_meta, "wins");
      bump(r.winner === "a" ? r.b_meta : r.a_meta, "losses");
    }
    if (r.winner !== "tie" && r.a_score != null && r.b_score != null && r.a_score !== r.b_score) {
      comparable++;
      if ((r.a_score > r.b_score) === (r.winner === "a")) agree++;
    }
  }
  return {
    picks: rows.length,
    judge_agreement: comparable ? +(agree / comparable).toFixed(2) : null,
    comparable,
    versions: Object.fromEntries(versions),
  };
}

// ---------- head-to-head judge (fit cancels out; run both orders to cancel position bias) ----------

export const PairSchema = z.object({
  winner: z.enum(["A", "B", "tie"]),
  reason: z.string(),
});

const PAIR_SYSTEM = (kind: "resume" | "letter") => `You are an experienced technical recruiter. Two ${kind === "resume" ? "resumes" : "cover letters"} for the SAME candidate and the SAME job are shown, built from the same underlying experience.
Pick the one that presents this candidate better for this job: clearer results and impact, more specific, better use of the job's terms, easier to scan. Do not prefer length for its own sake. Penalise anything that reads as exaggerated or unsupported.
Answer "tie" only if they are genuinely equivalent. reason: one sentence naming the decisive difference.`;

export async function judgePair(
  ai: AiClient,
  model: string,
  kind: "resume" | "letter",
  job: { title: string; company: string; requirements: Requirement[] },
  a: string,
  b: string,
): Promise<{ winner: "A" | "B" | "tie"; reason: string; usage: Usage }> {
  const reqs = job.requirements.map((r) => `- [${r.kind}] ${r.text}`).join("\n");
  const r = await ai.chat({
    model,
    system: PAIR_SYSTEM(kind),
    user: `Job: ${job.title} at ${job.company}\n<requirements>\n${reqs}\n</requirements>\n\n<A>\n${a}\n</A>\n\n<B>\n${b}\n</B>`,
    schema: PairSchema,
    temperature: 0,
    maxTokens: 600,
    thinking: false,
  });
  return { ...r.data, usage: r.usage };
}

/** Run both orders; only a consistent preference counts as a win. Returns "x", "y" or "tie". */
export async function judgePairBothWays(
  ai: AiClient,
  model: string,
  kind: "resume" | "letter",
  job: { title: string; company: string; requirements: Requirement[] },
  x: string,
  y: string,
): Promise<{ result: "x" | "y" | "tie"; reasons: string[]; usage: Usage }> {
  const first = await judgePair(ai, model, kind, job, x, y);
  const second = await judgePair(ai, model, kind, job, y, x);
  const v1 = first.winner === "A" ? "x" : first.winner === "B" ? "y" : "tie";
  const v2 = second.winner === "A" ? "y" : second.winner === "B" ? "x" : "tie";
  const usage = {
    calls: first.usage.calls + second.usage.calls,
    prompt_tokens: first.usage.prompt_tokens + second.usage.prompt_tokens,
    completion_tokens: first.usage.completion_tokens + second.usage.completion_tokens,
    neurons: first.usage.neurons + second.usage.neurons,
  };
  return { result: v1 === v2 ? v1 : "tie", reasons: [first.reason, second.reason], usage };
}

// ---------- outcome tracking (D26) ----------

export const CALLBACK_STATUSES = ["interview", "offer"];

export interface OutcomeGroup {
  version: string;
  applied: number;
  callbacks: number;
  offers: number;
  rejected: number;
  waiting: number;
  callback_rate: number | null;
}

/** Callback rate per resume version (prompt version · mode · quick/polished). Small n: read as a trend, not proof. */
export function outcomeStats(rows: { status: string; prompt_version: string; mode: string; usage: unknown }[]): { total: OutcomeGroup; groups: OutcomeGroup[] } {
  const empty = (version: string): OutcomeGroup => ({ version, applied: 0, callbacks: 0, offers: 0, rejected: 0, waiting: 0, callback_rate: null });
  const groups = new Map<string, OutcomeGroup>();
  const total = empty("all");
  for (const r of rows) {
    let usage: any = r.usage;
    if (typeof usage === "string") {
      try {
        usage = JSON.parse(usage);
      } catch {
        usage = {};
      }
    }
    const version = `${r.prompt_version} · ${r.mode} · ${usage?.passes === 2 ? "polished" : "quick"}`;
    const g = groups.get(version) ?? empty(version);
    groups.set(version, g);
    for (const x of [g, total]) {
      x.applied++;
      if (CALLBACK_STATUSES.includes(r.status)) x.callbacks++;
      if (r.status === "offer") x.offers++;
      if (r.status === "rejected") x.rejected++;
      if (r.status === "applied") x.waiting++;
    }
  }
  for (const x of [total, ...groups.values()]) x.callback_rate = x.applied ? Math.round((x.callbacks / x.applied) * 100) / 100 : null;
  return { total, groups: [...groups.values()].sort((a, b) => b.applied - a.applied) };
}
