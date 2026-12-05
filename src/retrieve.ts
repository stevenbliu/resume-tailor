// Hybrid retrieval in plain code (DESIGN.md D3, D10): cosine + BM25 per requirement, fused with RRF.
import type { Bullet, Requirement } from "./types.ts";

const STOP = new Set(
  "a an and are as at be by for from has have in is it its of on or that the to was were will with you your we our their this those these who what using use used experience years year strong ability work working team".split(
    " ",
  ),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0,
    na = 0,
    nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export class Bm25 {
  private docs: string[][];
  private df = new Map<string, number>();
  private avgLen: number;
  constructor(texts: string[], private k1 = 1.2, private b = 0.75) {
    this.docs = texts.map(tokenize);
    for (const d of this.docs) for (const t of new Set(d)) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.avgLen = this.docs.reduce((s, d) => s + d.length, 0) / Math.max(1, this.docs.length);
  }
  scores(query: string): number[] {
    const q = [...new Set(tokenize(query))];
    const N = this.docs.length;
    return this.docs.map((d) => {
      let s = 0;
      for (const t of q) {
        const f = d.filter((x) => x === t).length;
        if (!f) continue;
        const df = this.df.get(t) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        s += idf * ((f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.length) / (this.avgLen || 1))));
      }
      return s;
    });
  }
}

/** Indices of the top n scores (score > 0 only), best first; ties broken by index for determinism. */
export function topN(scores: number[], n: number): number[] {
  return scores
    .map((s, i) => [s, i] as const)
    .filter(([s]) => s > 0)
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .slice(0, n)
    .map(([, i]) => i);
}

/** Reciprocal rank fusion of several ranked lists. */
export function rrf(lists: number[][], k = 60): Map<number, number> {
  const out = new Map<number, number>();
  for (const list of lists) list.forEach((idx, rank) => out.set(idx, (out.get(idx) ?? 0) + 1 / (k + rank + 1)));
  return out;
}

export interface RetrieveInput {
  bullets: Bullet[];
  bulletText: (b: Bullet) => string;
  requirements: Requirement[];
  /** One embedding per requirement, same order. Empty → keyword-only. */
  requirementVectors: Float32Array[];
  perRequirement: number;
  topK: number;
}

export interface RetrieveResult {
  ids: string[];
  /** bullet id → requirement ids it was retrieved for */
  matched: Record<string, string[]>;
}

export function requirementQuery(r: Requirement): string {
  return r.keywords.length ? `${r.text} (${r.keywords.join(", ")})` : r.text;
}

export function retrieve(inp: RetrieveInput): RetrieveResult {
  const { bullets, requirements } = inp;
  const bm25 = new Bm25(bullets.map(inp.bulletText));
  const perReq: { req: Requirement; ranked: number[]; fused: Map<number, number> }[] = [];

  requirements.forEach((req, ri) => {
    const lists: number[][] = [];
    const qv = inp.requirementVectors[ri];
    if (qv) {
      const cos = bullets.map((b) => (b.embedding ? cosine(qv, b.embedding) : 0));
      lists.push(topN(cos, inp.perRequirement));
    }
    lists.push(topN(bm25.scores(requirementQuery(req)), inp.perRequirement));
    const fused = rrf(lists);
    const ranked = [...fused.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([i]) => i);
    perReq.push({ req, ranked, fused });
  });

  const chosen: number[] = [];
  const seen = new Set<number>();
  const take = (i: number) => {
    if (!seen.has(i) && chosen.length < inp.topK) {
      seen.add(i);
      chosen.push(i);
    }
  };
  // Round-robin first: every requirement gets its top 2 (musts first) so none is starved.
  const order = [...perReq].sort((a, b) => (a.req.kind === b.req.kind ? 0 : a.req.kind === "must" ? -1 : 1));
  for (let round = 0; round < 2; round++) for (const p of order) if (p.ranked[round] !== undefined) take(p.ranked[round]);
  // Then fill by best fused score across requirements, musts weighted higher.
  const agg = new Map<number, number>();
  for (const p of perReq) {
    const w = p.req.kind === "must" ? 1 : 0.6;
    for (const [i, s] of p.fused) agg.set(i, Math.max(agg.get(i) ?? 0, s * w));
  }
  [...agg.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).forEach(([i]) => take(i));

  const matched: Record<string, string[]> = {};
  for (const i of chosen) {
    matched[bullets[i].id] = perReq.filter((p) => p.fused.has(i)).map((p) => p.req.id);
  }
  return { ids: chosen.map((i) => bullets[i].id), matched };
}
