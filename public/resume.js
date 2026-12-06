import { groupSkills } from "./skills.js";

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

function skillsBlock(skills) {
  const groups = groupSkills(skills);
  if (groups.length === 1 && !groups[0][0]) return `<div>${skills.map(esc).join(" · ")}</div>`;
  return groups.map(([g, s]) => `<div class="skill-line"><b>${esc(g)}:</b> ${s.map(esc).join(", ")}</div>`).join("");
}

/**
 * Which bullets to cut first when the page overflows: ones that cover no requirement, then ones that
 * cover only nice-to-haves, then the rest; within a tier, the last bullet of the role with the most bullets.
 */
export function trimOrder(content, requirements = []) {
  const kind = new Map(requirements.map((r) => [r.id, r.kind]));
  const tier = (b) => {
    const cov = (b.covers || []).filter((id) => kind.has(id));
    if (!cov.length) return 0;
    return cov.some((id) => kind.get(id) === "must") ? 2 : 1;
  };
  const counts = new Map(content.sections.map((s) => [s.role_id, s.bullets.length]));
  const all = content.sections.flatMap((s) => s.bullets.map((b, i) => ({ role_id: s.role_id, source_id: b.source_id, tier: tier(b), pos: i })));
  const order = [];
  const left = new Map(counts);
  const remaining = [...all];
  while (remaining.length) {
    remaining.sort((a, b) => a.tier - b.tier || left.get(b.role_id) - left.get(a.role_id) || b.pos - a.pos);
    const next = remaining.shift();
    order.push(next.source_id);
    left.set(next.role_id, left.get(next.role_id) - 1);
  }
  return order;
}

// Density steps tried before suggesting cuts (font pt, line-height, section gap pt).
export const DENSITY = [
  [10.5, 1.3, 12],
  [10.25, 1.25, 10],
  [10, 1.22, 9],
  [9.75, 1.2, 8],
];
const PAGE_PX = 11 * 96;

/** Shrinks type in small steps until the page fits one letter page; reports what it did. Browser only. */
export function fitToPage(pageEl) {
  const height = () => {
    const prev = pageEl.style.minHeight;
    pageEl.style.minHeight = "0";
    const h = pageEl.scrollHeight;
    pageEl.style.minHeight = prev;
    return h;
  };
  let step = 0;
  for (; step < DENSITY.length; step++) {
    const [pt, lh, gap] = DENSITY[step];
    pageEl.style.fontSize = `${pt}pt`;
    pageEl.style.lineHeight = String(lh);
    pageEl.style.setProperty("--gap", `${gap}pt`);
    if (height() <= PAGE_PX) break;
  }
  const h = height();
  return { fits: h <= PAGE_PX, fill: Math.round((h / PAGE_PX) * 100), step: Math.min(step, DENSITY.length - 1), overflowPx: Math.max(0, h - PAGE_PX) };
}

export function renderResume({ resume, profile, roles, job }) {
  const content = resume.content;
  const bulletsByRole = new Map(content.sections.map((s) => [s.role_id, s.bullets]));
  const sorted = [...roles].sort((a, b) => dateKey(b.end).localeCompare(dateKey(a.end)) || dateKey(b.start).localeCompare(dateKey(a.start)));
  const block = (r) => {
    const bs = bulletsByRole.get(r.id) || [];
    const dates = [fmt(r.start), fmt(r.end)].filter(Boolean).join(" – ");
    return `<div class="role"><div class="role-line"><span><b>${esc(r.title)}</b>${r.org ? `, ${esc(r.org)}` : ""}${r.location ? ` · ${esc(r.location)}` : ""}</span><span class="dates">${esc(dates)}</span></div>
      ${bs.length ? `<ul>${bs.map((b) => `<li data-src="${esc(b.source_id)}">${esc(b.text)}</li>`).join("")}</ul>` : ""}</div>`;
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
    ${content.skills.length ? `<h2>Skills</h2>${skillsBlock(content.skills)}` : ""}`;

  const reqText = new Map((job?.requirements || []).map((r) => [r.id, r.text]));
  const flags = resume.flags.filter((f) => f.level !== "info");
  const infos = resume.flags.filter((f) => f.level === "info");
  const s = resume.usage?.stats;
  const panel = `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
      <div><b>${esc(job?.title || "")}</b> · ${esc(job?.company || "")}<br><span class="info">${esc(resume.model)} · ${esc(resume.mode)}${
        s ? ` · ${s.mustCovered}/${s.mustTotal} must-haves · ${s.bullets} bullets` : ""
      }${resume.usage?.neurons ? ` · ${Math.round(resume.usage.neurons)} neurons` : ""}</span></div>
      <button onclick="print()">Print / Save PDF</button></div>
    <div id="fit" class="info"></div>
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
      const pageEl = document.getElementById("page");
      pageEl.innerHTML = page;
      document.getElementById("panel").innerHTML = panel;
      const cuts = trimOrder(data.resume.content, data.job?.requirements || []);
      const showFit = () => {
        const f = fitToPage(pageEl);
        const el = document.getElementById("fit");
        const smaller = f.step ? ` · type shrunk ${f.step} step${f.step > 1 ? "s" : ""}` : "";
        if (f.fits) el.innerHTML = `📄 Fits one page (${f.fill}% full)${smaller}`;
        else {
          const lines = Math.ceil(f.overflowPx / 17);
          el.innerHTML = `<span class="warn">📄 Over one page by ~${lines} line${lines > 1 ? "s" : ""}</span> <button id="trim">Trim weakest bullet</button>`;
          document.getElementById("trim").onclick = () => {
            const next = cuts.find((src) => pageEl.querySelector(`li[data-src="${CSS.escape(src)}"]`));
            if (!next) return;
            const li = pageEl.querySelector(`li[data-src="${CSS.escape(next)}"]`);
            const ul = li.parentElement;
            li.remove();
            if (!ul.children.length) ul.remove();
            showFit();
          };
        }
        el.dataset.fits = String(f.fits);
        el.dataset.fill = String(f.fill);
      };
      showFit();
      window.__fit = showFit;
      document.title = `${data.profile.name || "Resume"} – ${data.job?.company || ""}`;
    })
    .catch((e) => (document.getElementById("panel").textContent = e.message));
}
