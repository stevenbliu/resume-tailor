import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AiError, chatJson, closeTruncatedJson, extractContent, jsonSchemaFor, parseJsonLoose, withRetry } from "../src/ai.ts";

const S = z.object({ answer: z.string(), n: z.number() });

describe("extractContent", () => {
  it("reads OpenAI-style, legacy and parsed shapes", () => {
    expect(extractContent({ choices: [{ message: { content: "x" } }] })).toBe("x");
    expect(extractContent({ response: { a: 1 } })).toEqual({ a: 1 });
    expect(extractContent("raw")).toBe("raw");
    expect(extractContent({})).toBeNull();
  });
});

describe("parseJsonLoose", () => {
  it("handles fences and chatter", () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonLoose('Sure! {"a":2} hope that helps')).toEqual({ a: 2 });
    expect(parseJsonLoose({ a: 3 })).toEqual({ a: 3 });
    expect(() => parseJsonLoose("nope")).toThrow(AiError);
  });

  it("repairs output that stops before the final closers (seen with Gemma letters)", () => {
    const cut = '{\n "greeting": "Hi",\n "paragraphs": [\n  {"text": "a", "source_ids": ["b_1"]}\n ]';
    expect(parseJsonLoose(cut)).toEqual({ greeting: "Hi", paragraphs: [{ text: "a", source_ids: ["b_1"] }] });
    expect(parseJsonLoose('{"a": ["x", "y')).toEqual({ a: ["x", "y"] });
    expect(closeTruncatedJson('{"a": 1}')).toBeNull();
    expect(closeTruncatedJson('{"a": ]')).toBeNull();
  });
});

describe("jsonSchemaFor", () => {
  it("emits a plain JSON schema without $schema", () => {
    const js = jsonSchemaFor(S);
    expect(js.$schema).toBeUndefined();
    expect(js.type).toBe("object");
    expect(js.required).toEqual(["answer", "n"]);
  });
});

const reply = (content: string, neurons = 1) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, neurons } });

describe("chatJson", () => {
  it("returns validated data and usage", async () => {
    const inputs: any[] = [];
    const r = await chatJson(async (_m, input) => (inputs.push(input), reply('{"answer":"hi","n":3}')), { model: "@cf/google/gemma-4-26b-a4b-it", system: "s", user: "u", schema: S });
    expect(r.data).toEqual({ answer: "hi", n: 3 });
    expect(r.usage).toEqual({ calls: 1, prompt_tokens: 10, completion_tokens: 5, neurons: 1 });
    expect(inputs[0].chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(inputs[0].response_format.type).toBe("json_schema");
  });

  it("uses reasoning_effort for gpt-oss and nothing when thinking is on", async () => {
    const inputs: any[] = [];
    const run = async (_m: string, input: any) => (inputs.push(input), reply('{"answer":"a","n":1}'));
    await chatJson(run, { model: "@cf/openai/gpt-oss-120b", system: "s", user: "u", schema: S });
    await chatJson(run, { model: "@cf/google/gemma-4-26b-a4b-it", system: "s", user: "u", schema: S, thinking: true });
    expect(inputs[0].reasoning_effort).toBe("low");
    expect(inputs[1].chat_template_kwargs).toBeUndefined();
  });

  it("retries once with the validation error, summing usage", async () => {
    const seen: any[] = [];
    const outs = [reply('{"answer":"hi"}', 2), reply('{"answer":"hi","n":1}', 3)];
    const r = await chatJson(async (_m, input) => (seen.push(structuredClone(input.messages)), outs.shift()), { model: "m", system: "s", user: "u", schema: S });
    expect(r.data.n).toBe(1);
    expect(r.usage.neurons).toBe(5);
    expect(seen[1].at(-1).content).toMatch(/invalid.*n/);
  });

  it("withRetry retries transient errors once and passes others through", async () => {
    let n = 0;
    const flaky = withRetry(async () => {
      if (n++ === 0) throw new Error("3040: Out of capacity");
      return "ok";
    }, 0);
    expect(await flaky("m", {})).toBe("ok");
    const bad = withRetry(async () => {
      throw new Error("5035 requires paid plan");
    }, 0);
    await expect(bad("m", {})).rejects.toThrow(/5035/);
  });

  it("throws after two failures", async () => {
    await expect(chatJson(async () => reply("not json"), { model: "m", system: "s", user: "u", schema: S })).rejects.toThrow(/failed validation twice/);
  });
});
