import bankJson from "../eval/fixtures/bank.json" with { type: "json" };
import type { AiClient, ChatRequest } from "../src/ai.ts";
import type { Bullet, Profile, Role } from "../src/types.ts";

export function fixtureBank(): { profile: Profile; roles: Role[]; bullets: Bullet[] } {
  const roles: Role[] = bankJson.roles.map((r, i) => ({ id: r.id, kind: r.kind as Role["kind"], title: r.title, org: r.org, location: r.location, start: r.start, end: r.end, summary: "", sort: i }));
  const bullets: Bullet[] = bankJson.roles.flatMap((r) => r.bullets.map((b) => ({ id: b.id, role_id: r.id, text: b.text, skills: b.skills })));
  return { profile: bankJson.profile, roles, bullets };
}

/** Deterministic fake embedding: bag of hashed tokens, so similar text → similar vectors. */
export function fakeVec(text: string, dim = 64): Float32Array {
  const v = new Float32Array(dim);
  for (const t of text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    let h = 0;
    for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % dim] += 1;
  }
  return v;
}

/** Fake AiClient: chat answers come from a handler keyed on the system prompt. */
export function fakeAi(handler: (req: ChatRequest<unknown>) => unknown, embedModel = "fake-embed"): AiClient & { calls: ChatRequest<unknown>[] } {
  const calls: ChatRequest<unknown>[] = [];
  return {
    calls,
    async chat<T>(req: ChatRequest<T>) {
      calls.push(req as ChatRequest<unknown>);
      const data = req.schema.parse(handler(req as ChatRequest<unknown>));
      return { data, usage: { calls: 1, prompt_tokens: 100, completion_tokens: 50, neurons: 2 } };
    },
    async embed(_model, texts) {
      return { vectors: texts.map((t) => fakeVec(t)), usage: { calls: 1, prompt_tokens: texts.length, completion_tokens: 0, neurons: 0.1 } };
    },
  };
}
