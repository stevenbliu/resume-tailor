import { qualityPanel } from "./resume.js";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const id = typeof location !== "undefined" ? new URLSearchParams(location.search).get("id") : null;

export function renderLetter({ letter, profile, job }, today = new Date()) {
  const c = letter.content;
  const contact = [profile.email, profile.phone, profile.location, ...profile.links].filter(Boolean).map(esc).join(" · ");
  const date = today.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  const page = `<h1>${esc(profile.name || "Your Name")}</h1><div class="contact">${contact}</div>
    <p>${esc(date)}</p>
    ${job?.company ? `<p>${esc(job.company)}<br>Re: ${esc(job.title)}</p>` : ""}
    <p>${esc(c.greeting)}</p>
    ${c.paragraphs.map((p) => `<p>${esc(p.text)}</p>`).join("")}
    <p>${esc(c.closing)}<br>${esc(profile.name)}</p>`;

  const warns = letter.flags.filter((f) => f.level !== "info");
  const infos = letter.flags.filter((f) => f.level === "info");
  const s = letter.usage?.stats;
  const panel = `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
      <div><b>Cover letter</b> · ${esc(job?.title || "")} · ${esc(job?.company || "")}<br><span class="info">${esc(letter.model)}${s ? ` · ${s.words} words` : ""}${
        letter.usage?.neurons ? ` · ${Math.round(letter.usage.neurons)} neurons` : ""
      }</span></div>
      <button onclick="print()">Print / Save PDF</button></div>
    ${qualityPanel(letter.scores)}
    ${warns.length ? `<h4>Check these</h4>${warns.map((f) => `<div class="${f.level}">• ${esc(f.message)}</div>`).join("")}` : `<h4 class="info">No grounding flags.</h4>`}
    ${infos.length ? `<details><summary class="info">${infos.length} notes</summary>${infos.map((f) => `<div class="info">• ${esc(f.message)}</div>`).join("")}</details>` : ""}
    <div class="info" style="margin-top:6px">Click the letter to edit before printing (edits are not saved).</div>`;
  return { page, panel };
}

if (id && typeof document !== "undefined") {
  fetch(`/api/cover-letters/${encodeURIComponent(id)}`)
    .then((r) => r.json())
    .then((data) => {
      if (data.error) throw new Error(data.error);
      const { page, panel } = renderLetter(data);
      document.getElementById("page").innerHTML = page;
      document.getElementById("panel").innerHTML = panel;
      document.title = `${data.profile.name || "Cover letter"} – ${data.job?.company || ""}`;
    })
    .catch((e) => (document.getElementById("panel").textContent = e.message));
}
