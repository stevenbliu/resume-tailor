import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import { renderResume } from "../public/resume.js";
import { fixtureBank } from "./helpers.ts";

describe("renderResume", () => {
  const { profile, roles } = fixtureBank();
  const data = {
    profile,
    roles,
    job: { id: "j1", company: "Acme", title: "Eng", requirements: [{ id: "R2", text: "Rust", kind: "must", keywords: [] }] },
    resume: {
      model: "@cf/x", mode: "retrieve", usage: { neurons: 120, stats: { mustCovered: 1, mustTotal: 2, bullets: 1 } },
      flags: [{ level: "warn", code: "new_term", message: '"<b>x</b>" is not in the source' }],
      content: {
        summary: "Backend engineer.",
        sections: [{ role_id: "r_ledgerly", bullets: [{ source_id: "b_l1", text: "Built <Kafka> things", covers: [] }] }],
        skills: ["Go"],
        gaps: [{ requirement_id: "R2", reason: "none" }],
      },
    },
  };

  it("orders jobs newest first, shows all jobs + education, only chosen projects, and escapes HTML", () => {
    const { page, panel } = renderResume(data);
    expect(page.indexOf("Ledgerly")).toBeLessThan(page.indexOf("ShipFast"));
    expect(page).toContain("Metro Transit Authority");
    expect(page).toContain("University of Texas at Austin");
    expect(page).not.toContain("Flight Delay Predictor");
    expect(page).toContain("Built &lt;Kafka&gt; things");
    expect(page).toContain("Mar 2022 – Present");
    expect(panel).toContain("Rust: none");
    expect(panel).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(panel).toContain("120 neurons");
  });
});
