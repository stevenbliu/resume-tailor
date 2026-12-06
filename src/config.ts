// One place for model IDs and retrieval knobs (DESIGN.md D9). The eval picks the defaults.
export type RetrievalMode = "retrieve" | "full";

export interface RunConfig {
  chatModel: string;
  embedModel: string;
  mode: RetrievalMode;
  /** Let the model "think" before answering. Costs output tokens (neurons). */
  thinking: boolean;
  /** Candidates kept per requirement before fusion. */
  perRequirement: number;
  /** Max bullets passed to the tailoring call in retrieve mode. */
  topK: number;
  /** 1 = single tailoring call (v1); 2 = draft → critique → revise (DESIGN.md D23). */
  passes: 1 | 2;
  /** Rubric judge; a different model family than the writer (D22). */
  judgeModel: string;
}

export const DEFAULT_CONFIG: RunConfig = {
  chatModel: "@cf/google/gemma-4-26b-a4b-it",
  embedModel: "@cf/qwen/qwen3-embedding-0.6b",
  mode: "retrieve",
  thinking: false,
  perRequirement: 12,
  topK: 50,
  passes: 1,
  judgeModel: "@cf/openai/gpt-oss-120b",
};

export const CHAT_MODELS = [
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/zai-org/glm-4.7-flash",
  "@cf/openai/gpt-oss-120b",
] as const;

export function resolveConfig(overrides: Partial<RunConfig> | undefined): RunConfig {
  const c = { ...DEFAULT_CONFIG };
  if (!overrides) return c;
  if (typeof overrides.chatModel === "string" && overrides.chatModel.startsWith("@cf/")) c.chatModel = overrides.chatModel;
  if (overrides.mode === "full" || overrides.mode === "retrieve") c.mode = overrides.mode;
  if (typeof overrides.thinking === "boolean") c.thinking = overrides.thinking;
  if (Number.isInteger(overrides.topK) && overrides.topK! > 0) c.topK = Math.min(overrides.topK!, 200);
  if (overrides.passes === 1 || overrides.passes === 2) c.passes = overrides.passes;
  if (typeof overrides.judgeModel === "string" && overrides.judgeModel.startsWith("@cf/")) c.judgeModel = overrides.judgeModel;
  if (Number.isInteger(overrides.perRequirement) && overrides.perRequirement! > 0) c.perRequirement = Math.min(overrides.perRequirement!, 50);
  return c;
}
