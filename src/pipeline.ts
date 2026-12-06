// The workflow (DESIGN.md D5): code orchestrates fixed steps; the model only sees what we pass.
import type { AiClient } from "./ai.ts";
import type { RunConfig } from "./config.ts";
import { EXTRACT_SYSTEM, extractUser, LETTER_PROMPT_VERSION, LETTER_SYSTEM, letterUser, SPLIT_SYSTEM, splitUser, TAILOR_SYSTEM, tailorUser, PROMPT_VERSION } from "./prompts.ts";
import { requirementQuery, retrieve } from "./retrieve.ts";
import { ExtractSchema, LetterSchema, SplitSchema, TailorSchema, type ExtractResult, type SplitResult } from "./schemas.ts";
import type { Bullet, CoverLetter, Flag, Profile, Requirement, Role, TailoredResume, Usage } from "./types.ts";
import { addUsage, emptyUsage } from "./types.ts";
import { verify, verifyLetter } from "./verify.ts";

export async function splitImport(ai: AiClient, text: string, cfg: RunConfig): Promise<{ data: SplitResult; usage: Usage }> {
  const r = await ai.chat({ model: cfg.chatModel, system: SPLIT_SYSTEM, user: splitUser(text), schema: SplitSchema, temperature: 0, maxTokens: 8192, thinking: cfg.thinking });
  return r;
}

export async function extractRequirements(ai: AiClient, posting: string, cfg: RunConfig): Promise<{ data: ExtractResult; usage: Usage }> {
  const r = await ai.chat({ model: cfg.chatModel, system: EXTRACT_SYSTEM, user: extractUser(posting), schema: ExtractSchema, temperature: 0, maxTokens: 3000, thinking: cfg.thinking });
  // Re-number defensively so ids are unique and stable.
  const seen = new Set<string>();
  r.data.requirements = r.data.requirements.map((q, i) => {
    let id = q.id && /^R\d+$/.test(q.id) && !seen.has(q.id) ? q.id : `R${i + 1}`;
    while (seen.has(id)) id = `R${i + 1}_${seen.size}`;
    seen.add(id);
    return { ...q, id };
  });
  return r;
}

/** Text embedded for a bullet: role context helps the vector match. */
export function bulletEmbedText(b: Bullet, role: Role | undefined): string {
  return role ? `${role.title}${role.org ? ` at ${role.org}` : ""}: ${b.text}` : b.text;
}

export interface TailorInput {
  profile: Profile;
  roles: Role[];
  bullets: Bullet[];
  requirements: Requirement[];
  company: string;
  title: string;
}

export interface TailorOutput {
  resume: TailoredResume;
  flags: Flag[];
  stats: ReturnType<typeof verify>["stats"];
  usage: Usage;
  candidates: string[];
  model: string;
  mode: RunConfig["mode"];
  prompt_version: string;
}

export interface LetterInput {
  profile: Profile;
  roles: Role[];
  /** Source bullets of the resume the letter is based on. */
  sources: Bullet[];
  requirements: Requirement[];
  posting: string;
  company: string;
  title: string;
  motivation: string;
}

export interface LetterOutput {
  letter: CoverLetter;
  flags: Flag[];
  stats: ReturnType<typeof verifyLetter>["stats"];
  usage: Usage;
  model: string;
  prompt_version: string;
}

export async function writeCoverLetter(ai: AiClient, inp: LetterInput, cfg: RunConfig): Promise<LetterOutput> {
  const r = await ai.chat({
    model: cfg.chatModel,
    system: LETTER_SYSTEM,
    user: letterUser(inp),
    schema: LetterSchema,
    temperature: 0.5,
    maxTokens: 2048,
    thinking: cfg.thinking,
  });
  const v = verifyLetter({
    letter: r.data,
    sources: new Map(inp.sources.map((b) => [b.id, b])),
    roles: new Map(inp.roles.map((x) => [x.id, x])),
    profile: inp.profile,
    motivation: inp.motivation,
    posting: inp.posting,
    company: inp.company,
    title: inp.title,
  });
  return { letter: v.clean, flags: v.flags, stats: v.stats, usage: r.usage, model: cfg.chatModel, prompt_version: LETTER_PROMPT_VERSION };
}

export async function tailor(ai: AiClient, inp: TailorInput, cfg: RunConfig): Promise<TailorOutput> {
  let usage = emptyUsage();
  const roleMap = new Map(inp.roles.map((r) => [r.id, r]));
  let candidates: Bullet[] = inp.bullets;

  if (cfg.mode === "retrieve" && inp.bullets.length > cfg.topK) {
    let vectors: Float32Array[] = [];
    const embedded = inp.bullets.some((b) => b.embedding && b.embed_model === cfg.embedModel);
    if (embedded) {
      const e = await ai.embed(cfg.embedModel, inp.requirements.map(requirementQuery));
      vectors = e.vectors;
      usage = addUsage(usage, e.usage);
    }
    const usable = inp.bullets.map((b) => (b.embed_model === cfg.embedModel ? b : { ...b, embedding: null }));
    const res = retrieve({
      bullets: usable,
      bulletText: (b) => `${b.text} ${b.skills.join(" ")}`,
      requirements: inp.requirements,
      requirementVectors: vectors,
      perRequirement: cfg.perRequirement,
      topK: cfg.topK,
    });
    const keep = new Set(res.ids);
    candidates = inp.bullets.filter((b) => keep.has(b.id));
  }

  const r = await ai.chat({
    model: cfg.chatModel,
    system: TAILOR_SYSTEM,
    user: tailorUser({ requirements: inp.requirements, roles: inp.roles, bullets: candidates, profile: inp.profile, company: inp.company, title: inp.title }),
    schema: TailorSchema,
    temperature: 0.3,
    maxTokens: 4096,
    thinking: cfg.thinking,
  });
  usage = addUsage(usage, r.usage);

  // Verify against the candidates the model actually saw, so citing an unseen bullet is caught.
  const v = verify({
    resume: r.data,
    bullets: new Map(candidates.map((b) => [b.id, b])),
    roles: roleMap,
    profile: inp.profile,
    requirements: inp.requirements,
  });
  return {
    resume: v.clean,
    flags: v.flags,
    stats: v.stats,
    usage,
    candidates: candidates.map((b) => b.id),
    model: cfg.chatModel,
    mode: cfg.mode,
    prompt_version: PROMPT_VERSION,
  };
}
