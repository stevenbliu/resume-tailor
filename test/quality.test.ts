import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config.ts";
import { tailor } from "../src/pipeline.ts";
import { CRITIQUE_SYSTEM, REVISE_SYSTEM, TAILOR_SYSTEM_V2 } from "../src/prompts.ts";
import { bankText, hasTerm, judge, JudgeSchema, keywordCoverage, letterText, resumeText, summarisePreferences } from "../src/quality.ts";
import type { Requirement, TailoredResume } from "../src/types.ts";
import { fakeAi, fixtureBank } from "./helpers.ts";

const { profile, roles, bullets } = fixtureBank();
const reqs: Requirement[] = [
  { id: "R1", text: "Kafka streaming", kind: "must", keywords: ["Kafka", "PostgreSQL"] },
  { id: "R2", text: "Kubernetes", kind: "must", keywords: ["Kubernetes"] },
  { id: "R3", text: "Frontend", kind: "nice", keywords: ["React", "C++"] },
];
const resume: TailoredResume = {
  summary: "Backend engineer.",
  sections: [{ role_id: "r_ledgerly", bullets: [{ source_id: "b_l1", text: "Built a Go service on Kafka", covers: ["R1"] }] }],
  skills: ["Go", "Kafka"],
  gaps: [],
};

describe("hasTerm", () => {
  it("matches whole terms including tech punctuation", () => {
    expect(hasTerm("Built in C++ and Node.js", "c++")).toBe(true);
    expect(hasTerm("Built in C++", "C")).toBe(false);
    expect(hasTerm("Gopher", "Go")).toBe(false);
    expect(hasTerm("using Go.", "Go")).toBe(true);
  });
});

describe("keywordCoverage", () => {
  it("splits keywords into used, missing-but-available, and absent", () => {
    const c = keywordCoverage(reqs, bankText(profile, roles, bullets), resumeText(resume, roles, profile));
    expect(c.available.sort()).toEqual(["Kafka", "PostgreSQL", "React"]);
    expect(c.used).toEqual(["Kafka"]);
    expect(c.missing.sort()).toEqual(["PostgreSQL", "React"]);
    expect(c.absent.sort()).toEqual(["C++", "Kubernetes"]);
    expect(c.score).toBe(0.33);
  });
  it("scores 1 when nothing is available", () => {
    expect(keywordCoverage([{ id: "R1", text: "x", kind: "must", keywords: ["Swift"] }], "python", "").score).toBe(1);
  });
});

describe("text renderings", () => {
  it("resumeText lists jobs and education always, projects only if chosen", () => {
    const t = resumeText(resume, roles, profile);
    expect(t).toContain("Senior Backend Engineer, Ledgerly");
    expect(t).toContain("- Built a Go service on Kafka");
    expect(t).toContain("B.S. Computer Science");
    expect(t).not.toContain("Flight Delay Predictor");
    expect(t).toContain("Skills: Go, Kafka");
  });
  it("letterText joins parts", () => {
    expect(letterText({ greeting: "Hi,", closing: "Bye,", paragraphs: [{ text: "Body", source_ids: [] }] })).toBe("Hi,\n\nBody\n\nBye,");
  });
});

describe("judge", () => {
  it("sends the rubric and returns validated scores", async () => {
    const scores = { relevance: 4, impact: 3, specificity: 4, clarity: 5, keyword_fit: 3, overall: 7, top_issues: ["x"] };
    const ai = fakeAi(() => scores);
    const r = await judge(ai, "@cf/openai/gpt-oss-120b", "resume", { title: "Eng", company: "Acme", requirements: reqs }, "TEXT");
    expect(r.scores).toEqual(scores);
    expect(ai.calls[0].model).toBe("@cf/openai/gpt-oss-120b");
    expect(ai.calls[0].user).toContain("<resume>\nTEXT\n</resume>");
    expect(JudgeSchema.safeParse({ ...scores, overall: 11 }).success).toBe(false);
  });
});

describe("summarisePreferences", () => {
  it("computes judge agreement and per-version records", () => {
    const s = summarisePreferences([
      { winner: "a", a_score: 8, b_score: 6, a_meta: "v2", b_meta: "v1" },
      { winner: "b", a_score: 8, b_score: 6, a_meta: "v2", b_meta: "v1" },
      { winner: "tie", a_score: 7, b_score: 7, a_meta: "v2", b_meta: "v1" },
      { winner: "a", a_score: null, b_score: 6, a_meta: "v2", b_meta: "v1" },
    ]);
    expect(s.picks).toBe(4);
    expect(s.comparable).toBe(2);
    expect(s.judge_agreement).toBe(0.5);
    expect(s.versions.v2).toEqual({ wins: 2, losses: 1, ties: 1 });
  });
});

describe("tailor with passes = 2", () => {
  it("runs draft → critique → revise, feeds checker flags to the critique, and ships the checked revision", async () => {
    const draft: TailoredResume = {
      summary: "Engineer.",
      sections: [{ role_id: "r_ledgerly", bullets: [{ source_id: "b_l1", text: "Built a Go service on Kafka handling 99k events", covers: ["R1"] }] }],
      skills: ["Go"],
      gaps: [{ requirement_id: "R2", reason: "none" }],
    };
    const revised: TailoredResume = { ...draft, sections: [{ role_id: "r_ledgerly", bullets: [{ source_id: "b_l1", text: "Built a Go event-ingestion service on Kafka processing 40k payment events per second", covers: ["R1"] }] }] };
    const ai = fakeAi((req) => {
      if (req.system === TAILOR_SYSTEM_V2) return draft;
      if (req.system === CRITIQUE_SYSTEM) return { issues: [{ source_id: "b_l1", problem: "99k not in source", fix: "use 40k" }] };
      if (req.system === REVISE_SYSTEM) return revised;
      throw new Error("unexpected call");
    });
    const out = await tailor(ai, { profile, roles, bullets, requirements: reqs, company: "Acme", title: "Eng" }, resolveConfig({ passes: 2, mode: "full" }));
    expect(ai.calls.map((c) => c.system)).toEqual([TAILOR_SYSTEM_V2, CRITIQUE_SYSTEM, REVISE_SYSTEM]);
    expect(ai.calls[0].user).toContain("<keywords_you_have>");
    expect(ai.calls[1].user).toContain('new_number (b_l1): "99" is not in the source bullet.');
    expect(ai.calls[2].user).toContain("99k not in source → use 40k");
    expect(out.flags.filter((f) => f.level !== "info")).toEqual([]);
    expect(out.passes).toBe(2);
    expect(out.critique).toHaveLength(1);
    expect(out.coverage.used).toContain("Kafka");
  });
});

import { judgePairBothWays } from "../src/quality.ts";
import { stripCitations } from "../src/verify.ts";

describe("stripCitations", () => {
  it("removes echoed citations from text", () => {
    expect(stripCitations("Built X on Kafka. [source_id: b_l1]")).toBe("Built X on Kafka.");
    expect(stripCitations("Built X (b_l1, b_l2) fast")).toBe("Built X fast");
    expect(stripCitations("Cut costs by 30% (from $2M)")).toBe("Cut costs by 30% (from $2M)");
  });
});

describe("judgePairBothWays", () => {
  const job = { title: "Eng", company: "Acme", requirements: [] };
  it("counts only a preference that survives swapping sides", async () => {
    // Always prefers whatever is in slot A → position bias → tie.
    const biased = fakeAi(() => ({ winner: "A", reason: "first" }));
    expect((await judgePairBothWays(biased, "m", "resume", job, "x", "y")).result).toBe("tie");
    // Prefers the text containing "good" wherever it is.
    const fair = fakeAi((req) => ({ winner: /<A>\ngood/.test(req.user) ? "A" : "B", reason: "content" }));
    const r = await judgePairBothWays(fair, "m", "resume", job, "bad", "good");
    expect(r.result).toBe("y");
    expect(r.usage.calls).toBe(2);
  });
});
