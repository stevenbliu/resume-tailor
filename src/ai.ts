import { z } from "zod";
import type { Usage } from "./types.ts";
import { emptyUsage, addUsage } from "./types.ts";

export interface ChatRequest<T> {
  model: string;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  temperature?: number;
  maxTokens?: number;
  thinking?: boolean;
}

export interface ChatResult<T> {
  data: T;
  usage: Usage;
}

/** Everything the pipeline needs from a model provider. Faked in tests. */
export interface AiClient {
  chat<T>(req: ChatRequest<T>): Promise<ChatResult<T>>;
  embed(model: string, texts: string[]): Promise<{ vectors: Float32Array[]; usage: Usage }>;
}

export class AiError extends Error {
  constructor(
    message: string,
    readonly raw?: unknown,
  ) {
    super(message);
  }
}

/** Pull the answer out of the different response shapes Workers AI models use. */
export function extractContent(res: unknown): unknown {
  if (res == null) return null;
  if (typeof res === "string") return res;
  const r = res as Record<string, any>;
  const msg = r.choices?.[0]?.message;
  if (msg && msg.content != null) return msg.content;
  if (r.response != null) return r.response;
  if (r.output_text != null) return r.output_text;
  return null;
}

/** Parse model output into JSON, tolerating ```json fences and leading/trailing chatter. */
export function parseJsonLoose(content: unknown): unknown {
  if (content != null && typeof content === "object") return content;
  if (typeof content !== "string") throw new AiError("model returned no content");
  let s = content.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s);
  } catch (first) {
    const a = s.indexOf("{");
    if (a < 0) throw new AiError("model output is not JSON", content);
    const b = s.lastIndexOf("}");
    if (b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1));
      } catch {
        /* fall through to repair */
      }
    }
    // Models sometimes stop before the last fields/closers: close what is open.
    const repaired = closeTruncatedJson(s.slice(a));
    if (repaired) {
      try {
        return JSON.parse(repaired);
      } catch {
        /* report the original error */
      }
    }
    throw new AiError(`model output is not JSON: ${(first as Error).message}`, content);
  }
}

/** Close unterminated strings, arrays and objects at the end of a truncated JSON text. */
export function closeTruncatedJson(s: string): string | null {
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      if (stack.pop() !== (ch === "}" ? "{" : "[")) return null;
    }
  }
  if (!stack.length && !inStr) return null;
  let out = s.replace(/\s+$/, "");
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, "");
  while (stack.length) out += stack.pop() === "{" ? "}" : "]";
  return out;
}

export function usageOf(res: unknown): Usage {
  const u = (res as any)?.usage ?? {};
  return {
    calls: 1,
    prompt_tokens: Number(u.prompt_tokens ?? 0),
    completion_tokens: Number(u.completion_tokens ?? 0),
    neurons: Number(u.neurons ?? 0),
  };
}

export function jsonSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

function thinkingParams(model: string, thinking: boolean | undefined): Record<string, unknown> {
  if (thinking) return {};
  // gpt-oss ignores chat_template_kwargs; it takes an effort level instead.
  if (model.includes("gpt-oss")) return { reasoning_effort: "low" };
  return { chat_template_kwargs: { enable_thinking: false } };
}

type RunFn = (model: string, input: Record<string, unknown>) => Promise<unknown>;

/**
 * Run a chat call with JSON-schema output, validate with zod, retry once with the error.
 * `run` is injected so this is testable without Workers AI.
 */
export async function chatJson<T>(run: RunFn, req: ChatRequest<T>): Promise<ChatResult<T>> {
  const messages: { role: string; content: string }[] = [
    { role: "system", content: req.system },
    { role: "user", content: req.user },
  ];
  let usage = emptyUsage();
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await run(req.model, {
      messages,
      response_format: { type: "json_schema", json_schema: jsonSchemaFor(req.schema) },
      temperature: req.temperature ?? 0,
      max_tokens: req.maxTokens ?? 4096,
      ...thinkingParams(req.model, req.thinking),
    });
    usage = addUsage(usage, usageOf(res));
    const content = extractContent(res);
    const maxT = req.maxTokens ?? 4096;
    if ((usageOf(res).completion_tokens ?? 0) >= maxT) {
      const t = typeof content === "string" ? content : JSON.stringify(content);
      console.warn(`[ai] ${req.model} hit max_tokens=${maxT}; output head=${JSON.stringify(t.slice(0, 200))} tail=${JSON.stringify(t.slice(-120))}`);
    }
    try {
      const parsed = parseJsonLoose(content);
      const v = req.schema.safeParse(parsed);
      if (v.success) return { data: v.data, usage };
      lastErr = v.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
    } catch (e) {
      lastErr = (e as Error).message;
    }
    messages.push({ role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content) });
    messages.push({ role: "user", content: `That output was invalid (${lastErr}). Reply again with only JSON matching the schema.` });
  }
  throw new AiError(`model output failed validation twice: ${lastErr}`, messages.at(-2)?.content);
}

const EMBED_BATCH = 50;

/** Retry transient Workers AI failures (capacity 3040 / 429 / 5xx) once after a short pause. */
export function withRetry(run: RunFn, delayMs = 1500): RunFn {
  return async (model, input) => {
    try {
      return await run(model, input);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (!/3040|capacity|429|5\d\d|timeout|network/i.test(msg)) throw e;
      await new Promise((r) => setTimeout(r, delayMs));
      return run(model, input);
    }
  };
}

export function workersAi(ai: Ai): AiClient {
  const run: RunFn = withRetry((model, input) => (ai as any).run(model, input));
  return {
    chat: (req) => chatJson(run, req),
    async embed(model, texts) {
      const vectors: Float32Array[] = [];
      let usage = emptyUsage();
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const res: any = await run(model, { text: texts.slice(i, i + EMBED_BATCH) });
        if (!Array.isArray(res?.data)) throw new AiError("embedding response has no data", res);
        for (const v of res.data) vectors.push(Float32Array.from(v));
        usage = addUsage(usage, usageOf(res));
      }
      return { vectors, usage };
    },
  };
}
