// Experience coach (DESIGN.md D24): find weak bullets, ask me for the missing specifics,
// rewrite using only the original + my answers, check it, and let me accept.
import { z } from "zod";
import type { AiClient } from "./ai.ts";
import type { RunConfig } from "./config.ts";
import type { Bullet, Flag, Role, Usage } from "./types.ts";
import { numbersIn, specificTerms, termKey } from "./verify.ts";

const WEAK_OPENERS = /^(responsible for|worked on|helped|assisted|participated|involved in|tasked with|duties included|in charge of)\b/i;
const VAGUE = /\b(various|several|many|some|etc\.?|things|stuff|multiple)\b/i;

export interface Weakness {
  score: number;
  reasons: string[];
}

/** Cheap, deterministic "how much would coaching help" score. Higher = weaker. */
export function weakness(b: Bullet): Weakness {
  const reasons: string[] = [];
  let score = 0;
  const words = b.text.split(/\s+/).filter(Boolean).length;
  if (!/\d/.test(b.text)) {
    score += 2;
    reasons.push("no numbers (scale, result, time)");
  }
  if (WEAK_OPENERS.test(b.text.trim())) {
    score += 2;
    reasons.push("starts with a duty, not an achievement");
  }
  if (VAGUE.test(b.text)) {
    score += 1;
    reasons.push("vague words");
  }
  if (words < 9) {
    score += 1;
    reasons.push("very short");
  }
  if (words > 35) {
    score += 1;
    reasons.push("too long to scan");
  }
  if (!b.skills.length && !specificTerms(b.text).length) {
    score += 1;
    reasons.push("no tools or technologies named");
  }
  return { score, reasons };
}

export const QuestionsSchema = z.object({
  questions: z.array(z.object({ question: z.string(), why: z.string().default("") })).max(3).default([]),
});

export const CoachRewriteSchema = z.object({
  // skills first: Gemma sometimes loops on whitespace after a long string field (see DESIGN "Model output handling").
  skills: z.array(z.string()).default([]),
  text: z.string(),
});

export const COACH_VERSION = "2026-12-06.1";

const QUESTIONS_SYSTEM = `You are a resume coach helping a candidate strengthen one bullet from their own work history.
Ask up to 3 short, concrete questions that would let the bullet show scale, outcome, and the candidate's own contribution.
- Ask only about what is missing: do not ask for anything the bullet already states.
- Prefer questions with a numeric or specific answer ("Roughly how many users/requests/dollars?", "What changed afterwards, and by how much?", "Which part did you personally design or decide?", "Which tools or languages?").
- why: one short phrase on what the answer adds.
- If the bullet is already strong, return fewer questions or none.`;

const REWRITE_SYSTEM = `You rewrite one resume bullet using ONLY facts from the original bullet and the candidate's answers.
- Lead with what was built or achieved, then how, then the result. Strong past-tense verb first. At most 28 words.
- Use the candidate's numbers exactly as given; never estimate, round up, or add numbers, tools, or scope they did not state.
- If an answer is empty, "don't know", or vague, leave that detail out.
- skills: tools, languages and techniques named in the original or the answers.`;

export async function coachQuestions(ai: AiClient, cfg: RunConfig, b: Bullet, role: Role | undefined): Promise<{ questions: z.infer<typeof QuestionsSchema>["questions"]; usage: Usage }> {
  const w = weakness(b);
  const r = await ai.chat({
    model: cfg.chatModel,
    system: QUESTIONS_SYSTEM,
    user: `Role: ${role ? `${role.title}${role.org ? ` at ${role.org}` : ""}` : "(unknown)"}\nBullet: ${b.text}\nWeak points spotted: ${w.reasons.join("; ") || "none"}`,
    schema: QuestionsSchema,
    temperature: 0.3,
    maxTokens: 800,
    thinking: cfg.thinking,
  });
  return { questions: r.data.questions, usage: r.usage };
}

export interface Answer {
  question: string;
  answer: string;
}

export async function coachRewrite(
  ai: AiClient,
  cfg: RunConfig,
  b: Bullet,
  role: Role | undefined,
  answers: Answer[],
): Promise<{ text: string; skills: string[]; flags: Flag[]; usage: Usage }> {
  const qa = answers.filter((a) => a.answer.trim()).map((a, i) => `Q${i + 1}: ${a.question}\nA${i + 1}: ${a.answer.trim()}`).join("\n");
  const r = await ai.chat({
    model: cfg.chatModel,
    system: REWRITE_SYSTEM,
    user: `Role: ${role ? `${role.title}${role.org ? ` at ${role.org}` : ""}` : "(unknown)"}\n<original>\n${b.text}\n</original>\n<answers>\n${qa || "(none)"}\n</answers>`,
    schema: CoachRewriteSchema,
    temperature: 0.3,
    maxTokens: 400,
    thinking: cfg.thinking,
  });
  return { ...r.data, flags: checkCoached(b, role, answers, r.data.text), usage: r.usage };
}

/** Anything specific in the rewrite must come from the original bullet, its role, or my answers. */
export function checkCoached(b: Bullet, role: Role | undefined, answers: Answer[], text: string): Flag[] {
  const source = [b.text, b.skills.join(" "), role?.title ?? "", role?.org ?? "", ...answers.map((a) => a.answer)].join(" ");
  const norm = source.toLowerCase().replace(/[^a-z0-9+#.]+/g, " ");
  const nums = new Set(numbersIn(source));
  const flags: Flag[] = [];
  for (const n of numbersIn(text)) if (!nums.has(n)) flags.push({ level: "warn", code: "new_number", message: `"${n}" isn't in the original or your answers.` });
  for (const t of specificTerms(text)) if (!norm.includes(termKey(t))) flags.push({ level: "warn", code: "new_term", message: `"${t}" isn't in the original or your answers.` });
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words > 32) flags.push({ level: "info", code: "long", message: `${words} words; aim for ≤ 28.` });
  return flags;
}
