import { describe, expect, it } from "vitest";
import { checkCoached, coachQuestions, coachRewrite, weakness } from "../src/coach.ts";
import { resolveConfig } from "../src/config.ts";
import { fakeAi, fixtureBank } from "./helpers.ts";

const { roles, bullets } = fixtureBank();
const byId = new Map(bullets.map((b) => [b.id, b]));
const role = roles.find((r) => r.id === "r_metro");

describe("weakness", () => {
  it("ranks duty-style, number-free bullets as weak and metric bullets as strong", () => {
    const weak = weakness({ id: "x", role_id: "r", text: "Responsible for various reports", skills: [] });
    expect(weak.score).toBeGreaterThanOrEqual(6);
    expect(weak.reasons).toEqual(expect.arrayContaining(["no numbers (scale, result, time)", "starts with a duty, not an achievement", "vague words", "very short"]));
    expect(weakness(byId.get("b_l1")!).score).toBe(0);
    expect(weakness(byId.get("b_m2")!).score).toBeGreaterThan(weakness(byId.get("b_l2")!).score);
  });
});

describe("checkCoached", () => {
  it("allows facts from my answers and flags anything else", () => {
    const b = byId.get("b_m2")!; // "Built weekly SQL reports for the planning team"
    const answers = [{ question: "Who used them?", answer: "12 planners used them to set Tableau dashboards" }];
    expect(checkCoached(b, role, answers, "Built weekly SQL reports feeding Tableau dashboards for 12 planners")).toEqual([]);
    const flags = checkCoached(b, role, answers, "Built weekly SQL reports in Snowflake for 40 planners");
    expect(flags.map((f) => f.code).sort()).toEqual(["new_number", "new_term"]);
  });
});

describe("coach calls", () => {
  it("asks questions with the weak points, rewrites with my answers, and checks the result", async () => {
    const ai = fakeAi((req) =>
      req.schema.safeParse({ questions: [] }).success && "questions" in (req.schema as any).shape
        ? { questions: [{ question: "How many planners?", why: "scale" }] }
        : { text: "Built weekly SQL reports used by 12 planners to cut route-review time in half", skills: ["SQL"] },
    );
    const cfg = resolveConfig({});
    const q = await coachQuestions(ai, cfg, byId.get("b_m2")!, role);
    expect(q.questions).toHaveLength(1);
    expect(ai.calls[0].user).toContain("Weak points spotted: no numbers");
    const r = await coachRewrite(ai, cfg, byId.get("b_m2")!, role, [{ question: "How many planners?", answer: "12" }, { question: "Result?", answer: "" }]);
    expect(ai.calls[1].user).toContain("Q1: How many planners?\nA1: 12");
    expect(ai.calls[1].user).not.toContain("Result?");
    // "half" is a word, not a number; nothing new besides my answer.
    expect(r.flags).toEqual([]);
  });
});
