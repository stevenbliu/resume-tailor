const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const id = typeof location !== "undefined" ? new URLSearchParams(location.search).get("id") : null;

// "2023-06" → "Jun 2023"; anything else passes through.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (d) => {
  const m = /^(\d{4})-(\d{2})/.exec(d || "");
  return m ? `${MONTHS[+m[2] - 1]} ${m[1]}` : d || "";
};
const dateKey = (d) => (/present|current/i.test(d || "") ? "9999" : d || "0000");

/** Keyword coverage + judge scores block, shared by the resume and letter pages. */
export function qualityPanel(scores) {
  if (!scores) return "";
  const c = scores.coverage;
  const j = scores.judge;
  const out = [];
  if (c) {
    out.push(`<h4>Keywords 🔑 ${Math.round(c.score * 100)}% <span class="info">(${c.used.length}/${c.available.length} of the posting's terms you have)</span></h4>`);
    if (c.missing.length) out.push(`<div class="warn">• You have these but the page doesn't say them: ${c.missing.map(esc).join(", ")}</div>`);
  }
  if (j) {
    out.push(`<h4>Judge ⭐ ${j.overall}/10 <span class="info">relevance ${j.relevance} · impact ${j.impact} · specificity ${j.specificity} · clarity ${j.clarity} · keywords ${j.keyword_fit} (of 5)</span></h4>`);
    out.push(...j.top_issues.map((t) => `<div class="info">• ${esc(t)}</div>`));
  }
  return out.join("");
}

export function renderResume({ resume, profile, roles, job }) {
  const content = resume.content;
  const bulletsByRole = new Map(content.sections.map((s) => [s.role_id, s.bullets]));
  const sorted = [...roles].sort((a, b) => dateKey(b.end).localeCompare(dateKey(a.end)) || dateKey(b.start).localeCompare(dateKey(a.start)));
  const block = (r) => {
    const bs = bulletsByRole.get(r.id) || [];
    const dates = [fmt(r.start), fmt(r.end)].filter(Boolean).join(" – ");
    return `<div class="role"><div class="role-line"><span><b>${esc(r.title)}</b>${r.org ? `, ${esc(r.org)}` : ""}${r.location ? ` · ${esc(r.location)}` : ""}</span><span class="dates">${esc(dates)}</span></div>
      ${bs.length ? `<ul>${bs.map((b) => `<li>${esc(b.text)}</li>`).join("")}</ul>` : ""}</div>`;
  };
  // Jobs and education always show (no unexplained timeline gaps); projects/other only if chosen.
  const jobs = sorted.filter((r) => r.kind === "job");
  const projects = sorted.filter((r) => (r.kind === "project" || r.kind === "other") && bulletsByRole.has(r.id));
  const edu = sorted.filter((r) => r.kind === "education");
  const contact = [profile.email, profile.phone, profile.location, ...profile.links].filter(Boolean).map(esc).join(" · ");

  const page = `<h1>${esc(profile.name || "Your Name")}</h1><div class="contact">${contact}</div>
    ${content.summary ? `<p class="summary">${esc(content.summary)}</p>` : ""}
    ${jobs.length ? `<h2>Experience</h2>${jobs.map(block).join("")}` : ""}
    ${projects.length ? `<h2>Projects</h2>${projects.map(block).join("")}` : ""}
    ${edu.length ? `<h2>Education</h2>${edu.map(block).join("")}` : ""}
    ${content.skills.length ? `<h2>Skills</h2><div>${content.skills.map(esc).join(" · ")}</div>` : ""}`;

  const reqText = new Map((job?.requirements || []).map((r) => [r.id, r.text]));
  const flags = resume.flags.filter((f) => f.level !== "info");
  const infos = resume.flags.filter((f) => f.level === "info");
  const s = resume.usage?.stats;
  const panel = `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
      <div><b>${esc(job?.title || "")}</b> · ${esc(job?.company || "")}<br><span class="info">${esc(resume.model)} · ${esc(resume.mode)}${
        s ? ` · ${s.mustCovered}/${s.mustTotal} must-haves · ${s.bullets} bullets` : ""
      }${resume.usage?.neurons ? ` · ${Math.round(resume.usage.neurons)} neurons` : ""}</span></div>
      <button onclick="print()">Print / Save PDF</button></div>
    ${qualityPanel(resume.scores)}
    ${content.gaps.length ? `<h4>Gaps (not on the resume)</h4>${content.gaps.map((g) => `<div class="info">• ${esc(reqText.get(g.requirement_id) || g.requirement_id)}: ${esc(g.reason)}</div>`).join("")}` : ""}
    ${flags.length ? `<h4>Check these</h4>${flags.map((f) => `<div class="${f.level}">• ${esc(f.message)}</div>`).join("")}` : `<h4 class="info">No grounding flags.</h4>`}
    ${infos.length ? `<details><summary class="info">${infos.length} notes</summary>${infos.map((f) => `<div class="info">• ${esc(f.message)}</div>`).join("")}</details>` : ""}
    <div class="info" style="margin-top:6px">Click the page to make last-minute edits before printing (edits are not saved).</div>`;
  return { page, panel };
}

if (id && typeof document !== "undefined") {
  fetch(`/api/resumes/${encodeURIComponent(id)}`)
    .then((r) => r.json())
    .then((data) => {
      if (data.error) throw new Error(data.error);
      const { page, panel } = renderResume(data);
      document.getElementById("page").innerHTML = page;
      document.getElementById("panel").innerHTML = panel;
      document.title = `${data.profile.name || "Resume"} – ${data.job?.company || ""}`;
    })
    .catch((e) => (document.getElementById("panel").textContent = e.message));
}
