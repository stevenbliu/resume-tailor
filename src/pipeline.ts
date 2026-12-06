// The workflow (DESIGN.md D5): code orchestrates fixed steps; the model only sees what we pass.
import type { AiClient } from "./ai.ts";
import type { RunConfig } from "./config.ts";
import { CRITIQUE_SYSTEM, EXTRACT_SYSTEM, extractUser, keywordsYouHave, LETTER_PROMPT_VERSION, REVISE_SYSTEM, TAILOR_SYSTEM_V2, TAILOR_V2_VERSION, LETTER_SYSTEM, letterUser, SPLIT_SYSTEM, splitUser, TAILOR_SYSTEM, tailorUser, PROMPT_VERSION } from "./prompts.ts";
import { requirementQuery, retrieve } from "./retrieve.ts";
import { CritiqueSchema, ExtractSchema, LetterSchema, SplitSchema, TailorSchema, type ExtractResult, type SplitResult } from "./schemas.ts";
import type { Bullet, CoverLetter, Flag, Profile, Requirement, Role, TailoredResume, Usage } from "./types.ts";
import { addUsage, emptyUsage } from "./types.ts";
import { verify, verifyLetter } from "./verify.ts";
import { bankText, keywordCoverage, resumeText, type KeywordCoverage } from "./quality.ts";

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
  passes: RunConfig["passes"];
  prompt_version: string;
  coverage: KeywordCoverage;
  critique: { source_id: string; problem: string; fix: string }[];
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
  companyInfo?: string;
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
    companyInfo: inp.companyInfo,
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

  const bankAll = bankText(inp.profile, inp.roles, inp.bullets);
  const candMap = new Map(candidates.map((b) => [b.id, b]));
  const check = (draft: TailoredResume) =>
    // Verify against the candidates the model actually saw, so citing an unseen bullet is caught.
    verify({ resume: draft, bullets: candMap, roles: roleMap, profile: inp.profile, requirements: inp.requirements });
  const baseUser = tailorUser({ requirements: inp.requirements, roles: inp.roles, bullets: candidates, profile: inp.profile, company: inp.company, title: inp.title });

  let v: ReturnType<typeof verify>;
  let critique: { source_id: string; problem: string; fix: string }[] = [];
  if (cfg.passes === 1) {
    const r = await ai.chat({ model: cfg.chatModel, system: TAILOR_SYSTEM, user: baseUser, schema: TailorSchema, temperature: 0.3, maxTokens: 4096, thinking: cfg.thinking });
    usage = addUsage(usage, r.usage);
    v = check(r.data);
  } else {
    // Draft → critique → revise (DESIGN.md D23). The checker runs on the draft (its flags feed the
    // critique) and again on the final version, which is what ships.
    const have = keywordCoverage(inp.requirements, bankAll, "").available;
    const user = `${baseUser}

${keywordsYouHave(have)}`;
    const draft = await ai.chat({ model: cfg.chatModel, system: TAILOR_SYSTEM_V2, user, schema: TailorSchema, temperature: 0.4, maxTokens: 4096, thinking: cfg.thinking });
    usage = addUsage(usage, draft.usage);
    const dv = check(draft.data);
    const flagText = dv.flags.filter((f) => f.level !== "info" || f.code === "silent_gap" || f.code === "weak_cover").map((f) => `- ${f.code}${f.source_id ? ` (${f.source_id})` : ""}: ${f.message}`).join("\n");
    const draftJson = JSON.stringify(draft.data, null, 1);
    const c = await ai.chat({
      model: cfg.chatModel,
      system: CRITIQUE_SYSTEM,
      user: `${user}

<draft>
${draftJson}
</draft>

<checker_flags>
${flagText || "(none)"}
</checker_flags>`,
      schema: CritiqueSchema,
      temperature: 0.2,
      maxTokens: 2048,
      thinking: cfg.thinking,
    });
    usage = addUsage(usage, c.usage);
    critique = c.data.issues;
    const rev = await ai.chat({
      model: cfg.chatModel,
      system: REVISE_SYSTEM,
      user: `${user}

<draft>
${draftJson}
</draft>

<critique>
${critique.map((i) => `- ${i.source_id || "general"}: ${i.problem} → ${i.fix}`).join("\n") || "(no issues)"}
</critique>`,
      schema: TailorSchema,
      temperature: 0.3,
      maxTokens: 4096,
      thinking: cfg.thinking,
    });
    usage = addUsage(usage, rev.usage);
    v = check(rev.data);
  }

  const coverage = keywordCoverage(inp.requirements, bankAll, resumeText(v.clean, inp.roles, inp.profile));
  return {
    resume: v.clean,
    flags: v.flags,
    stats: v.stats,
    usage,
    candidates: candidates.map((b) => b.id),
    model: cfg.chatModel,
    mode: cfg.mode,
    passes: cfg.passes,
    prompt_version: cfg.passes === 1 ? PROMPT_VERSION : TAILOR_V2_VERSION,
    coverage,
    critique,
  };
}
