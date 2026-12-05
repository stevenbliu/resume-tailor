// Deterministic grounding checks (DESIGN.md D7). The model proposes; this decides what ships.
import type { Bullet, Flag, Profile, Requirement, Role, TailoredResume } from "./types.ts";

export const MAX_BULLETS = 18;
export const MAX_CHARS = 4200;

/** Numbers in a text, normalised to their digits ("$1.2M" → "1.2", "40%" → "40"). */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0].replace(/,/g, ""));
}

/**
 * Tokens that look like specific claims: acronyms (AWS), mixed case (PostgreSQL, gRPC),
 * tech punctuation (C++, Node.js, C#), alphanumerics (S3, K8s), or capitalised words that
 * do not start a sentence (Kafka, Google).
 */
export function specificTerms(text: string): string[] {
  const out: string[] = [];
  const words = text.split(/\s+/);
  words.forEach((raw, i) => {
    const w = raw.replace(/^[("'\[]+|[)"'\],;:!?]+$/g, "").replace(/\.$/, "");
    if (w.length < 2) return;
    const prevEndsSentence = i === 0 || /[.!?:]$/.test(words[i - 1]);
    const techy = /[+#]/.test(w) || /\w\.\w/.test(w) || (/\d/.test(w) && /[a-z]/i.test(w));
    const acronym = /^[A-Z]{2,}s?$/.test(w);
    const mixed = /[a-z][A-Z]/.test(w) || /^[A-Z][a-z]+[A-Z]/.test(w);
    const proper = /^[A-Z][a-z]/.test(w) && !prevEndsSentence;
    if (techy || acronym || mixed || proper) out.push(w);
  });
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#.]+/g, " ");

/**
 * Does a source plausibly support a requirement? Requirements with keywords need at least one
 * keyword in the source (loose prefix match, so "mentoring" matches "mentored"). Requirements
 * without keywords are not checked.
 */
export function supports(req: Requirement, normalisedSource: string): boolean {
  if (!req.keywords.length) return true;
  const srcWords = normalisedSource.split(/\s+/).filter(Boolean);
  return req.keywords.some((k) => {
    const kw = norm(k).trim();
    if (!kw) return false;
    if (normalisedSource.includes(kw)) return true;
    const parts = kw.split(/\s+/);
    return parts.every((p) => {
      const stem = p.slice(0, Math.max(4, Math.min(p.length, 6)));
      return srcWords.some((w) => w.startsWith(stem) || (w.length >= 4 && p.startsWith(w)));
    });
  });
}

export interface VerifyInput {
  resume: TailoredResume;
  bullets: Map<string, Bullet>;
  roles: Map<string, Role>;
  profile: Profile;
  requirements: Requirement[];
}

export interface VerifyResult {
  /** Resume with error-level bullets removed and sections regrouped by the source bullet's role. */
  clean: TailoredResume;
  flags: Flag[];
  stats: { bullets: number; chars: number; mustCovered: number; mustTotal: number; gaps: number };
}

export function verify({ resume, bullets, roles, profile, requirements }: VerifyInput): VerifyResult {
  const flags: Flag[] = [];
  const reqIds = new Set(requirements.map((r) => r.id));
  const reqById = new Map(requirements.map((r) => [r.id, r]));
  const used = new Set<string>();
  const byRole = new Map<string, TailoredResume["sections"][number]["bullets"]>();

  for (const section of resume.sections) {
    for (const tb of section.bullets) {
      const src = bullets.get(tb.source_id);
      if (!src) {
        flags.push({ level: "error", code: "unknown_source", message: `Dropped a bullet citing unknown source "${tb.source_id}": ${tb.text}` });
        continue;
      }
      if (used.has(src.id)) {
        flags.push({ level: "warn", code: "duplicate_source", message: `Dropped a second bullet from the same source.`, source_id: src.id });
        continue;
      }
      used.add(src.id);
      if (section.role_id !== src.role_id) {
        flags.push({ level: "info", code: "role_moved", message: `Bullet placed under its real role.`, source_id: src.id });
      }
      const role = roles.get(src.role_id);
      const sourceText = norm([src.text, src.skills.join(" "), role?.title ?? "", role?.org ?? ""].join(" "));
      const srcNums = new Set(numbersIn(src.text));
      for (const n of numbersIn(tb.text)) {
        if (!srcNums.has(n)) flags.push({ level: "warn", code: "new_number", message: `"${n}" is not in the source bullet.`, source_id: src.id });
      }
      for (const t of specificTerms(tb.text)) {
        if (!sourceText.includes(norm(t).trim())) flags.push({ level: "warn", code: "new_term", message: `"${t}" is not in the source bullet.`, source_id: src.id });
      }
      const covers = tb.covers.filter((c) => {
        const req = reqById.get(c);
        if (!req) return false;
        if (supports(req, sourceText)) return true;
        flags.push({ level: "info", code: "weak_cover", message: `Not counted as covering "${req.text}": none of its keywords are in the source.`, source_id: src.id });
        return false;
      });
      const list = byRole.get(src.role_id) ?? [];
      list.push({ ...tb, covers });
      byRole.set(src.role_id, list);
    }
  }

  // Skills must exist somewhere in the bank.
  const bankText = norm([profile.skills.join(" "), ...[...bullets.values()].map((b) => `${b.text} ${b.skills.join(" ")}`)].join(" "));
  const skills: string[] = [];
  for (const s of resume.skills) {
    if (bankText.includes(norm(s).trim())) skills.push(s);
    else flags.push({ level: "error", code: "unsupported_skill", message: `Dropped skill "${s}": not in your bank.` });
  }

  // The summary has no single source; check it against the whole bank (bullets, skills, roles).
  const wholeBank = bankText + " " + norm([...roles.values()].map((r) => `${r.title} ${r.org} ${r.summary}`).join(" ") + " " + profile.headline);
  const bankNums = new Set(numbersIn([...bullets.values()].map((b) => b.text).join(" ") + " " + [...roles.values()].map((r) => `${r.start} ${r.end} ${r.summary}`).join(" ")));
  for (const n of numbersIn(resume.summary)) {
    if (!bankNums.has(n)) flags.push({ level: "warn", code: "summary_number", message: `Summary number "${n}" is not in your bank.` });
  }
  for (const t of specificTerms(resume.summary)) {
    if (!wholeBank.includes(norm(t).trim())) flags.push({ level: "warn", code: "summary_term", message: `Summary term "${t}" is not in your bank.` });
  }

  const gaps = resume.gaps.filter((g) => reqIds.has(g.requirement_id));
  const covered = new Set([...byRole.values()].flat().flatMap((b) => b.covers));
  const gapIds = new Set(gaps.map((g) => g.requirement_id));
  const musts = requirements.filter((r) => r.kind === "must");
  for (const r of musts) {
    if (!covered.has(r.id) && !gapIds.has(r.id)) flags.push({ level: "info", code: "silent_gap", message: `Must-have not addressed: ${r.text}` });
  }

  const sections = [...byRole.entries()].map(([role_id, bs]) => ({ role_id, bullets: bs }));
  const all = sections.flatMap((s) => s.bullets);
  const chars = all.reduce((n, b) => n + b.text.length, 0) + resume.summary.length;
  if (all.length > MAX_BULLETS || chars > MAX_CHARS) {
    flags.push({ level: "warn", code: "too_long", message: `${all.length} bullets / ${chars} chars may not fit one page.` });
  }

  return {
    clean: { summary: resume.summary, sections, skills, gaps },
    flags,
    stats: { bullets: all.length, chars, mustCovered: musts.filter((r) => covered.has(r.id)).length, mustTotal: musts.length, gaps: gaps.length },
  };
}
