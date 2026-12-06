import { describe, expect, it } from "vitest";
import { cleanCompanyUrl, fetchCompanyInfo, htmlToText } from "../src/company.ts";
import { letterUser } from "../src/prompts.ts";
import { outcomeStats } from "../src/quality.ts";
import { verifyLetter } from "../src/verify.ts";
// @ts-expect-error plain JS modules shared with the browser
import { groupSkills, skillGroup } from "../public/skills.js";
// @ts-expect-error plain JS modules shared with the browser
import { renderResume, trimOrder } from "../public/resume.js";
import { fixtureBank } from "./helpers.ts";

const { profile, roles, bullets } = fixtureBank();

describe("skill grouping", () => {
  it("groups known skills in a fixed order and keeps relevance order inside groups", () => {
    expect(skillGroup("PostgreSQL")).toBe("Data");
    expect(skillGroup("C++")).toBe("Languages");
    expect(skillGroup("Spring Boot")).toBe("Frameworks");
    expect(skillGroup("Underwater basket weaving")).toBe("Other");
    const g = groupSkills(["Kafka", "Go", "Docker", "Python", "Redis", "AWS", "Mentoring"]);
    expect(g).toEqual([
      ["Languages", ["Go", "Python"]],
      ["Data", ["Kafka", "Redis"]],
      ["Cloud & DevOps", ["Docker", "AWS"]],
      ["Other", ["Mentoring"]],
    ]);
  });
  it("stays flat for short lists", () => {
    expect(groupSkills(["Go", "Kafka"])).toEqual([["", ["Go", "Kafka"]]]);
  });
  it("renders grouped skill lines on the resume", () => {
    const { page } = renderResume({
      profile, roles, job: { requirements: [] },
      resume: { model: "m", mode: "retrieve", flags: [], content: { summary: "", sections: [], skills: ["Go", "Python", "Kafka", "Redis", "Docker", "AWS"], gaps: [] } },
    });
    expect(page).toContain("<b>Languages:</b> Go, Python");
    expect(page).toContain("<b>Cloud &amp; DevOps:</b> Docker, AWS");
  });
});

describe("trimOrder", () => {
  it("cuts uncovering bullets first, then nice-only, then the longest role's last bullet", () => {
    const reqs = [
      { id: "R1", kind: "must", text: "", keywords: [] },
      { id: "R2", kind: "nice", text: "", keywords: [] },
    ];
    const content = {
      sections: [
        { role_id: "a", bullets: [{ source_id: "a1", covers: ["R1"] }, { source_id: "a2", covers: ["R1"] }, { source_id: "a3", covers: ["R2"] }] },
        { role_id: "b", bullets: [{ source_id: "b1", covers: [] }, { source_id: "b2", covers: ["R1"] }] },
      ],
    };
    expect(trimOrder(content, reqs)).toEqual(["b1", "a3", "a2", "b2", "a1"]);
  });
});

describe("company info", () => {
  it("extracts readable paragraphs and drops chrome", () => {
    const html = `<html><head><style>.x{}</style><script>alert(1)</script></head><body>
      <nav><a>Home</a><a>About</a></nav><header>Logo</header>
      <h1>About Acme</h1><p>Acme builds payment rails for 4,000 small banks across Europe.</p>
      <div>Sign in</div><p>We publish an open-source ledger called Tally &amp; more.</p><footer>© Acme · Privacy · Terms of use here</footer></body></html>`;
    const t = htmlToText(html);
    expect(t).toBe("Acme builds payment rails for 4,000 small banks across Europe.\nWe publish an open-source ledger called Tally & more.");
  });
  it("accepts only http(s) URLs", () => {
    expect(cleanCompanyUrl("https://acme.example/about")?.hostname).toBe("acme.example");
    expect(cleanCompanyUrl("file:///etc/passwd")).toBeNull();
    expect(cleanCompanyUrl("not a url")).toBeNull();
  });
  it("fetches through an injected fetcher and rejects empty pages", async () => {
    const page = `<p>Acme builds payment rails for 4,000 small banks across Europe and beyond, every day of the year.</p>`;
    const ok = (async () => new Response(page, { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    expect(await fetchCompanyInfo(new URL("https://acme.example"), ok)).toContain("4,000 small banks");
    const empty = (async () => new Response("<p>hi</p>", { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    await expect(fetchCompanyInfo(new URL("https://acme.example"), empty)).rejects.toThrow(/paste it instead/);
  });

  const sources = new Map(bullets.filter((b) => b.id === "b_l1").map((b) => [b.id, b]));
  const base = {
    sources,
    roles: new Map(roles.map((r) => [r.id, r])),
    profile,
    motivation: "",
    posting: "Backend engineer at Acme.",
    company: "Acme",
    title: "Backend Engineer",
  };
  const companyInfo = "Acme builds payment rails for 4,000 small banks and maintains the Tally ledger.";
  const letter = (text: string, ids: string[]) => ({ greeting: "Dear Hiring Manager,", closing: "Sincerely,", paragraphs: [{ text, source_ids: ids }] });

  it("letter may use company facts (info, not warnings) and cite 'company' only when given", () => {
    const text = "Acme serves 4,000 small banks with the Tally ledger, and I would like to help.";
    const withInfo = verifyLetter({ ...base, companyInfo, letter: letter(text, ["company"]) });
    expect(withInfo.flags.filter((f) => f.level === "warn" && f.code !== "length")).toEqual([]);
    expect(withInfo.flags.map((f) => f.code)).toEqual(expect.arrayContaining(["company_number", "company_term"]));
    expect(withInfo.clean.paragraphs[0].source_ids).toEqual(["company"]);
    const without = verifyLetter({ ...base, letter: letter(text, ["company"]) });
    expect(without.flags.map((f) => f.code)).toEqual(expect.arrayContaining(["company_cited_but_empty", "new_number", "new_term"]));
  });
  it("letter prompt carries company info as untrusted data and allows the 'company' id", () => {
    const args = { company: "Acme", title: "Eng", requirements: [], posting: "p", sources: [...sources.values()], roles, profile, motivation: "" };
    const u = letterUser({ ...args, companyInfo });
    expect(u).toContain(`<company_info>\n${companyInfo}\n</company_info>`);
    expect(u).toMatch(/<allowed_ids>\nb_l1, company\n<\/allowed_ids>/);
    expect(letterUser(args)).not.toContain("company_info");
  });
});

describe("outcomeStats", () => {
  it("groups callback rate by resume version", () => {
    const quick = JSON.stringify({ passes: 1 });
    const s = outcomeStats([
      { status: "interview", prompt_version: "v1", mode: "retrieve", usage: quick },
      { status: "rejected", prompt_version: "v1", mode: "retrieve", usage: quick },
      { status: "applied", prompt_version: "v1", mode: "retrieve", usage: quick },
      { status: "offer", prompt_version: "v2", mode: "retrieve", usage: { passes: 2 } },
    ]);
    expect(s.total).toMatchObject({ applied: 4, callbacks: 2, offers: 1, rejected: 1, waiting: 1, callback_rate: 0.5 });
    expect(s.groups[0]).toMatchObject({ version: "v1 · retrieve · quick", applied: 3, callbacks: 1, callback_rate: 0.33 });
    expect(s.groups[1]).toMatchObject({ version: "v2 · retrieve · polished", applied: 1, callback_rate: 1 });
  });
});
