import { describe, expect, it } from "vitest";
import type { Requirement, TailoredResume } from "../src/types.ts";
import { numbersIn, specificTerms, supports, verify } from "../src/verify.ts";
import { fixtureBank } from "./helpers.ts";

const { profile, roles, bullets } = fixtureBank();
const bulletMap = new Map(bullets.map((b) => [b.id, b]));
const roleMap = new Map(roles.map((r) => [r.id, r]));
const reqs: Requirement[] = [
  { id: "R1", text: "Kafka", kind: "must", keywords: ["Kafka"] },
  { id: "R2", text: "Kubernetes", kind: "must", keywords: ["Kubernetes"] },
  { id: "R3", text: "Rust", kind: "must", keywords: ["Rust"] },
];

const base = (over: Partial<TailoredResume> = {}): TailoredResume => ({
  summary: "Backend engineer building Go and Kafka services.",
  sections: [{ role_id: "r_ledgerly", bullets: [{ source_id: "b_l1", text: "Built a Go service on Kafka processing 40k payment events per second into PostgreSQL", covers: ["R1"] }] }],
  skills: ["Go", "Kafka"],
  gaps: [{ requirement_id: "R2", reason: "No Kubernetes experience in bank" }],
  ...over,
});

const codes = (r: ReturnType<typeof verify>) => r.flags.map((f) => f.code);

describe("helpers", () => {
  it("numbersIn normalises", () => {
    expect(numbersIn("cut from 850ms to 120ms, $1,200 and 30%")).toEqual(["850", "120", "1200", "30"]);
  });
  it("specificTerms catches tech and proper nouns but not sentence starts", () => {
    expect(specificTerms("Built services on Kafka with C++ and Node.js for AWS S3")).toEqual(["Kafka", "C++", "Node.js", "AWS", "S3"]);
  });
});

describe("verify", () => {
  it("passes a grounded resume and reports the silent gap", () => {
    const r = verify({ resume: base(), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(codes(r)).toEqual(["silent_gap"]); // R3 neither covered nor listed
    expect(r.stats).toMatchObject({ bullets: 1, mustCovered: 1, mustTotal: 3, gaps: 1 });
  });

  it("drops bullets with unknown sources", () => {
    const r = verify({ resume: base({ sections: [{ role_id: "r_x", bullets: [{ source_id: "b_nope", text: "Invented", covers: [] }] }] }), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(codes(r)).toContain("unknown_source");
    expect(r.clean.sections).toEqual([]);
  });

  it("flags new numbers and new tech terms", () => {
    const r = verify({
      resume: base({ sections: [{ role_id: "r_ledgerly", bullets: [{ source_id: "b_l1", text: "Built a Go service on Kafka and Kubernetes processing 90k events per second", covers: ["R1", "R2"] }] }] }),
      bullets: bulletMap, roles: roleMap, profile, requirements: reqs,
    });
    expect(r.flags.filter((f) => f.code === "new_number").map((f) => f.message)).toEqual(['"90" is not in the source bullet.']);
    expect(r.flags.some((f) => f.code === "new_term" && f.message.includes("Kubernetes"))).toBe(true);
  });

  it("does not count coverage claims the source can't support", () => {
    const r = verify({
      resume: base({ sections: [{ role_id: "r_ledgerly", bullets: [{ source_id: "b_l1", text: bulletMap.get("b_l1")!.text, covers: ["R1", "R2"] }] }] }),
      bullets: bulletMap, roles: roleMap, profile, requirements: reqs,
    });
    expect(r.clean.sections[0].bullets[0].covers).toEqual(["R1"]);
    expect(r.flags.some((f) => f.code === "weak_cover" && f.message.includes("Kubernetes"))).toBe(true);
  });

  it("supports() matches stems and multi-word keywords", () => {
    const src = "mentored 3 junior engineers through weekly code reviews";
    expect(supports({ id: "x", text: "", kind: "nice", keywords: ["mentoring"] }, src)).toBe(true);
    expect(supports({ id: "x", text: "", kind: "nice", keywords: ["code review"] }, src)).toBe(true);
    expect(supports({ id: "x", text: "", kind: "nice", keywords: ["Kubernetes"] }, src)).toBe(false);
    expect(supports({ id: "x", text: "", kind: "nice", keywords: [] }, src)).toBe(true);
  });

  it("drops skills that are nowhere in the bank", () => {
    const r = verify({ resume: base({ skills: ["Go", "Rust"] }), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(r.clean.skills).toEqual(["Go"]);
    expect(codes(r)).toContain("unsupported_skill");
  });

  it("drops duplicate sources and regroups by the real role", () => {
    const tb = { source_id: "b_s1", text: "Built Python REST APIs for shipment tracking used by 1,200 business customers", covers: [] };
    const r = verify({ resume: base({ sections: [{ role_id: "r_ledgerly", bullets: [tb, tb] }] }), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(codes(r)).toEqual(expect.arrayContaining(["duplicate_source", "role_moved"]));
    expect(r.clean.sections).toEqual([{ role_id: "r_shipfast", bullets: [tb] }]);
  });

  it("checks the summary against the whole bank", () => {
    const r = verify({ resume: base({ summary: "Engineer with 17 years of Rust experience." }), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(codes(r)).toEqual(expect.arrayContaining(["summary_number", "summary_term"]));
  });

  it("removes gaps and covers that cite unknown requirements", () => {
    const r = verify({ resume: base({ gaps: [{ requirement_id: "R99", reason: "x" }] }), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(r.clean.gaps).toEqual([]);
  });

  it("warns when the resume is too long for a page", () => {
    const all = bullets.filter((b) => b.role_id === "r_ledgerly" || b.role_id === "r_shipfast" || b.role_id === "r_metro" || b.role_id === "r_delay");
    const sections = [{ role_id: "x", bullets: all.map((b) => ({ source_id: b.id, text: b.text, covers: [] })) }];
    const r = verify({ resume: base({ sections }), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(r.stats.bullets).toBe(18);
    const more = verify({ resume: base({ sections: [{ role_id: "x", bullets: [...sections[0].bullets, { source_id: "b_c1", text: bulletMap.get("b_c1")!.text, covers: [] }] }] }), bullets: bulletMap, roles: roleMap, profile, requirements: reqs });
    expect(codes(more)).toContain("too_long");
  });
});
