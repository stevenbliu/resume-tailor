import { describe, expect, it } from "vitest";
import { Bm25, cosine, retrieve, rrf, tokenize, topN } from "../src/retrieve.ts";
import type { Requirement } from "../src/types.ts";
import { fakeVec, fixtureBank } from "./helpers.ts";

describe("tokenize", () => {
  it("keeps tech tokens and drops stopwords", () => {
    expect(tokenize("Experience with C++, Node.js and the AWS cloud.")).toEqual(["c++", "node.js", "aws", "cloud"]);
  });
});

describe("scoring primitives", () => {
  it("cosine is 1 for identical and 0 for orthogonal vectors", () => {
    expect(cosine(Float32Array.of(1, 2), Float32Array.of(1, 2))).toBeCloseTo(1);
    expect(cosine(Float32Array.of(1, 0), Float32Array.of(0, 1))).toBe(0);
    expect(cosine(Float32Array.of(0, 0), Float32Array.of(1, 1))).toBe(0);
  });

  it("bm25 ranks the doc with the rare query term first", () => {
    const s = new Bm25(["kafka streaming service", "python api", "python python scripts"]).scores("kafka");
    expect(topN(s, 3)).toEqual([0]);
  });

  it("rrf rewards items ranked well in several lists", () => {
    const f = rrf([[1, 2, 3], [2, 1, 4]]);
    expect(f.get(1)).toBeCloseTo(f.get(2)!);
    expect(f.get(1)!).toBeGreaterThan(f.get(3)!);
    expect(f.get(4)!).toBeLessThan(f.get(1)!);
  });

  it("topN is deterministic on ties", () => {
    expect(topN([1, 1, 1, 0], 2)).toEqual([0, 1]);
  });
});

describe("retrieve", () => {
  const { bullets } = fixtureBank();
  const withVecs = bullets.map((b) => ({ ...b, embedding: fakeVec(b.text) }));
  const reqs: Requirement[] = [
    { id: "R1", text: "Event streaming with Kafka", kind: "must", keywords: ["Kafka"] },
    { id: "R2", text: "Frontend work in React", kind: "nice", keywords: ["React"] },
    { id: "R3", text: "Workflow orchestration", kind: "must", keywords: ["Airflow"] },
  ];

  it("finds the obvious bullet for each requirement and respects topK", () => {
    const res = retrieve({ bullets: withVecs, bulletText: (b) => b.text, requirements: reqs, requirementVectors: reqs.map((r) => fakeVec(r.text)), perRequirement: 5, topK: 6 });
    expect(res.ids.length).toBeLessThanOrEqual(6);
    expect(res.ids).toContain("b_l1"); // Kafka
    expect(res.ids).toContain("b_s3"); // React
    expect(res.ids).toContain("b_s2"); // Airflow
    expect(res.matched["b_l1"]).toContain("R1");
  });

  it("works keyword-only when no vectors are given", () => {
    const res = retrieve({ bullets, bulletText: (b) => b.text, requirements: reqs, requirementVectors: [], perRequirement: 5, topK: 10 });
    expect(res.ids).toContain("b_l1");
    expect(res.ids).toContain("b_s2");
  });

  it("is deterministic", () => {
    const a = retrieve({ bullets: withVecs, bulletText: (b) => b.text, requirements: reqs, requirementVectors: reqs.map((r) => fakeVec(r.text)), perRequirement: 5, topK: 8 });
    const b = retrieve({ bullets: withVecs, bulletText: (b) => b.text, requirements: reqs, requirementVectors: reqs.map((r) => fakeVec(r.text)), perRequirement: 5, topK: 8 });
    expect(a).toEqual(b);
  });

  it("does not starve a requirement when others dominate", () => {
    const many: Requirement[] = [...Array(8)].map((_, i) => ({ id: `K${i}`, text: "Kafka Go PostgreSQL services", kind: "must", keywords: [] }));
    const res = retrieve({ bullets, bulletText: (b) => b.text, requirements: [...many, reqs[1]], requirementVectors: [], perRequirement: 5, topK: 4 });
    expect(res.ids).toContain("b_s3");
  });
});
