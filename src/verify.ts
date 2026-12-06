// Deterministic grounding checks (DESIGN.md D7). The model proposes; this decides what ships.
import type { Bullet, CoverLetter, Flag, Profile, Requirement, Role, TailoredResume } from "./types.ts";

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

/** "Go-based" → "Go": generic suffixes are not claims; the base term is. */
export const termKey = (t: string) => norm(t.replace(/-(based|driven|focused|heavy|first|native|scale|level|powered|centric)$/i, "")).trim();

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

/** Models sometimes echo the citation into the text ("… PostgreSQL. [source_id: b_l1]"). */
export function stripCitations(text: string): string {
  return text
    .replace(/\s*[\[(]\s*(?:source(?:_id)?s?\s*[:=]\s*)?b_[a-z0-9_]+(?:\s*,\s*b_[a-z0-9_]+)*\s*[\])]/gi, "")
    .replace(/\s+([.,;])/g, "$1")
    .trim();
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
    for (const raw of section.bullets) {
      const tb = { ...raw, text: stripCitations(raw.text) };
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
        if (!sourceText.includes(termKey(t))) flags.push({ level: "warn", code: "new_term", message: `"${t}" is not in the source bullet.`, source_id: src.id });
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
    if (!wholeBank.includes(termKey(t))) flags.push({ level: "warn", code: "summary_term", message: `Summary term "${t}" is not in your bank.` });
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

// ---------- cover letters (DESIGN.md D16-D19) ----------

export const LETTER_MIN_WORDS = 150;
export const LETTER_MAX_WORDS = 450;
const CLICHES = [/i am writing to express/i, /\bpassionate\b/i, /\bthrilled\b/i, /\bperfect fit\b/i];

const SIGNOFF = /\n*\s*(sincerely|best regards|kind regards|regards|best|thank you|thanks|warm regards|respectfully),?\s*(\n.*)?$/i;
const GREETING = /^\s*(dear|hello|hi)\b[^,\n]*,\s*/i;

/** Remove greetings/sign-offs the model put inside paragraphs and drop empty paragraphs. */
export function cleanParagraphs(ps: CoverLetter["paragraphs"]): CoverLetter["paragraphs"] {
  return ps
    .map((p, i, all) => {
      let text = p.text;
      if (i === 0) text = text.replace(GREETING, "");
      if (i === all.length - 1) text = text.replace(SIGNOFF, "");
      return { ...p, text: text.trim() };
    })
    .filter((p) => p.text.length > 0);
}

export interface VerifyLetterInput {
  letter: CoverLetter;
  /** The experience entries the letter was allowed to draw on. */
  sources: Map<string, Bullet>;
  roles: Map<string, Role>;
  profile: Profile;
  motivation: string;
  posting: string;
  company: string;
  title: string;
  /** Third-party text about the company; its facts may appear as facts about the company, never as mine. */
  companyInfo?: string;
}

export interface VerifyLetterResult {
  clean: CoverLetter;
  flags: Flag[];
  stats: { words: number; paragraphs: number };
}

export function verifyLetter(inp: VerifyLetterInput): VerifyLetterResult {
  const flags: Flag[] = [];
  const srcText = [...inp.sources.values()].map((b) => `${b.text} ${b.skills.join(" ")}`).join(" ");
  const roleText = [...inp.roles.values()].map((r) => `${r.title} ${r.org}`).join(" ");
  const p = inp.profile;
  // What I may claim about myself, plus the job's own name.
  const mine = norm([srcText, roleText, inp.motivation, p.name, p.headline, p.skills.join(" "), inp.company, inp.title].join(" "));
  const posting = norm(inp.posting);
  const myNums = new Set(numbersIn(`${srcText} ${inp.motivation}`));
  const postingNums = new Set(numbersIn(inp.posting));
  const companyInfo = inp.companyInfo?.trim() ?? "";
  const companyText = norm(companyInfo);
  const companyNums = new Set(numbersIn(companyInfo));

  const hasNote = !!inp.motivation.trim();
  const paragraphs = cleanParagraphs(inp.letter.paragraphs).map((para, i) => {
    const ids: string[] = [];
    for (const raw of para.source_ids) {
      const id = raw.trim();
      if (id === "company") {
        if (companyInfo) ids.push(id);
        else flags.push({ level: "info", code: "company_cited_but_empty", message: `Paragraph ${i + 1} cited company info you didn't add.` });
      } else if (id === "note") {
        // Citing an empty note is sloppy bookkeeping, not a factual claim; the text checks below still run.
        if (hasNote) ids.push(id);
        else flags.push({ level: "info", code: "note_cited_but_empty", message: `Paragraph ${i + 1} cited a note you didn't write.` });
      } else if (inp.sources.has(id)) ids.push(id);
      else if (inp.sources.has(`b_${id}`)) ids.push(`b_${id}`);
      else if (id === "me" || id === "profile") continue;
      else flags.push({ level: "warn", code: "unknown_source", message: `Paragraph ${i + 1} cites unknown source "${id}".` });
    }
    for (const n of numbersIn(para.text)) {
      if (myNums.has(n)) continue;
      if (companyNums.has(n)) {
        flags.push({ level: "info", code: "company_number", message: `Paragraph ${i + 1}: "${n}" comes from the company info. Fine about the company, wrong if claimed as yours.` });
        continue;
      }
      flags.push(
        postingNums.has(n)
          ? { level: "warn", code: "posting_number", message: `Paragraph ${i + 1}: "${n}" comes from the posting, not your experience. Check it isn't claimed as yours.` }
          : { level: "warn", code: "new_number", message: `Paragraph ${i + 1}: "${n}" is not in your experience.` },
      );
    }
    const seen = new Set<string>();
    for (const t of specificTerms(para.text)) {
      const k = termKey(t);
      if (!k || seen.has(k) || mine.includes(k)) continue;
      seen.add(k);
      if (companyText.includes(k)) {
        flags.push({ level: "info", code: "company_term", message: `Paragraph ${i + 1}: "${t}" comes from the company info. Fine about the company, wrong if claimed as your experience.` });
        continue;
      }
      flags.push(
        posting.includes(k)
          ? { level: "info", code: "posting_term", message: `Paragraph ${i + 1}: "${t}" comes from the posting. Fine about the company, wrong if claimed as your experience.` }
          : { level: "warn", code: "new_term", message: `Paragraph ${i + 1}: "${t}" is not in your experience or the posting.` },
      );
    }
    for (const re of CLICHES) {
      if (re.test(para.text) && !re.test(inp.motivation)) flags.push({ level: "info", code: "cliche", message: `Paragraph ${i + 1}: cliché "${para.text.match(re)![0]}".` });
    }
    return { text: stripCitations(para.text), source_ids: ids };
  });

  const words = paragraphs.reduce((n, para) => n + para.text.split(/\s+/).filter(Boolean).length, 0);
  if (words < LETTER_MIN_WORDS || words > LETTER_MAX_WORDS) flags.push({ level: "warn", code: "length", message: `${words} words; aim for 250-350.` });

  return { clean: { greeting: inp.letter.greeting, paragraphs, closing: inp.letter.closing }, flags, stats: { words, paragraphs: paragraphs.length } };
}
