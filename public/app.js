const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const csv = (s) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const STATUSES = ["saved", "tailored", "applied", "interview", "offer", "rejected", "withdrawn"];
const KINDS = ["job", "project", "education", "other"];

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("on"), 2600);
}

async function api(method, path, body) {
  const res = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function busy(btn, fn) {
  btn.disabled = true;
  btn.classList.add("spin");
  try {
    return await fn();
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.classList.remove("spin");
  }
}

const neurons = (u) => (u && u.neurons ? ` · ${Math.round(u.neurons)} neurons` : "");

// ---------- tabs ----------
document.querySelectorAll("nav.tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("nav.tabs button").forEach((x) => x.classList.toggle("on", x === b));
    document.querySelectorAll("section.tab").forEach((s) => s.classList.toggle("on", s.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === "bank") loadBank();
  }),
);

// ---------- jobs ----------
// Outcome stats (D26): callback rate per resume version, from the versions I actually sent.
async function loadStats() {
  const s = await api("GET", "/api/stats");
  const el = $("#stats");
  if (!s.total.applied) {
    el.innerHTML = `<span class="muted">📊 Outcomes appear here once you mark jobs "applied" (the sent resume version is recorded).</span>`;
    return;
  }
  const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
  const row = (g) => `<tr><td>${esc(g.version)}</td><td>${g.applied}</td><td>${g.callbacks}</td><td>${pct(g.callback_rate)}</td><td>${g.offers}</td><td>${g.rejected}</td><td>${g.waiting}</td></tr>`;
  el.innerHTML = `<div class="row"><b>📊 Outcomes</b><span class="muted">callback = interview or offer · small numbers are a trend, not proof</span></div>
    <table class="jobs stats"><thead><tr><th>Resume version</th><th>Applied</th><th>Callbacks</th><th>Rate</th><th>Offers</th><th>Rejected</th><th>Waiting</th></tr></thead>
    <tbody>${s.groups.map(row).join("")}${s.groups.length > 1 ? row({ ...s.total, version: "all" }) : ""}</tbody></table>`;
}

async function loadJobs() {
  loadStats().catch(() => {});
  const jobs = await api("GET", "/api/jobs");
  $("#jobs").innerHTML =
    jobs
      .map(
        (j) => `<tr data-id="${j.id}">
      <td><a href="#" data-open="${j.id}">${esc(j.company || "—")}</a></td><td>${esc(j.title)}</td>
      <td><select data-status="${j.id}">${STATUSES.map((s) => `<option ${s === j.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
      <td title="resumes · cover letters">📄 ${j.resumes} · ✉️ ${j.letters ?? 0}</td><td><button class="icon" title="Delete" data-del="${j.id}">✕</button></td></tr>`,
      )
      .join("") || `<tr><td colspan="5" class="muted">No jobs yet.</td></tr>`;
}

$("#jobs").addEventListener("click", async (e) => {
  const open = e.target.closest("[data-open]");
  if (open) {
    e.preventDefault();
    showJob(open.dataset.open);
  }
  const del = e.target.closest("[data-del]");
  if (del && confirm("Delete this job and its resumes?")) {
    await api("DELETE", `/api/jobs/${del.dataset.del}`);
    $("#job-detail").innerHTML = "";
    loadJobs();
  }
});
$("#jobs").addEventListener("change", async (e) => {
  const s = e.target.closest("[data-status]");
  if (s) {
    const out = await api("PATCH", `/api/jobs/${s.dataset.status}`, { status: s.value });
    if (s.value === "applied" && out.job?.sent_resume_id) toast("Recorded the resume version you sent");
    loadStats().catch(() => {});
    if ($("#job-detail [data-job]")?.dataset.job === s.dataset.status) showJob(s.dataset.status);
  }
});

$("#add-job").addEventListener("click", (e) =>
  busy(e.target, async () => {
    const { job, usage } = await api("POST", "/api/jobs", { posting: $("#posting").value, url: $("#posting-url").value });
    $("#posting").value = "";
    $("#posting-url").value = "";
    toast(`Read ${job.requirements.length} requirements${neurons(usage)}`);
    await loadJobs();
    showJob(job.id);
  }),
);

async function showJob(id) {
  const { job, resumes, letters } = await api("GET", `/api/jobs/${id}`);
  const el = $("#job-detail");
  el.innerHTML = `<div class="card" data-job="${job.id}">
    <div class="row"><h3 class="grow" style="margin:0">${esc(job.title)} · ${esc(job.company)}</h3>
      ${job.url ? `<a href="${esc(job.url)}" target="_blank" rel="noopener">posting ↗</a>` : ""}
      <select id="mode" title="Retrieval mode"><option value="retrieve">search bank</option><option value="full">whole bank</option></select>
      <select id="passes" title="Quick = one pass. Polished = draft, critique, revise (3 calls)."><option value="1">quick</option><option value="2">polished</option></select>
      <button class="btn primary" id="tailor">Tailor resume</button></div>
    <div style="margin:10px 0">${job.requirements.map((r) => `<span class="pill ${r.kind}" title="${esc(r.keywords.join(", "))}">${esc(r.id)} ${esc(r.text)}</span>`).join("")}</div>
    <label>Notes</label><textarea id="notes" style="min-height:50px">${esc(job.notes)}</textarea>
    ${job.applied_at ? `<div class="muted" style="margin-top:6px">📮 Applied ${esc(job.applied_at.slice(0, 10))}: the ✅ versions were recorded as sent. Click ✅ on another row to change.</div>` : ""}
    <div id="resumes" style="margin-top:10px">${resumes.map((r) => resumeRow(r, job)).join("") || `<span class="muted">No resumes yet.</span>`}</div>
    ${resumes.length > 1 ? `<button class="btn" id="compare" style="margin-top:6px" title="Blind side-by-side: pick the better one">Compare 2 selected</button>` : ""}
    <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
    <label for="motivation">Why this job, in your own words (optional). The cover letter uses only this for "why you"; leave blank for a neutral line.</label>
    <textarea id="motivation" style="min-height:60px" placeholder="e.g. I use their product daily; I want to work on payments at scale">${esc(job.motivation)}</textarea>
    <details id="company-box" ${job.company_info ? "open" : ""} style="margin-top:8px"><summary>🏢 Company info for the letter ${job.company_info ? `<span class="pill">${job.company_info.length} chars</span>` : `<span class="muted">(optional)</span>`}</summary>
      <div class="row" style="margin-top:6px"><input id="company-url" class="grow" placeholder="About / mission / blog page URL" value="${esc(job.company_url || "")}"><button class="btn" id="company-fetch">Fetch</button></div>
      <textarea id="company-info" style="min-height:70px;margin-top:6px" placeholder="…or paste a few paragraphs about the company. The letter may use these facts about the company, never as yours.">${esc(job.company_info || "")}</textarea>
    </details>
    <div class="row" style="margin-top:8px"><button class="btn primary" id="letter" ${resumes.length ? "" : "disabled title='Tailor a resume first'"}>Write cover letter</button>
      <span class="muted">${resumes.length ? "Uses the newest resume's bullets." : "Tailor a resume first."}</span></div>
    <div id="letters" style="margin-top:8px">${letters.map((l) => letterRow(l, job)).join("")}</div>
  </div>`;
  $("#notes").addEventListener("change", (e) => api("PATCH", `/api/jobs/${id}`, { notes: e.target.value }));
  $("#company-info").addEventListener("change", async (e) => {
    await api("PATCH", `/api/jobs/${id}`, { company_info: e.target.value });
    toast("Company info saved");
  });
  $("#company-fetch").addEventListener("click", (e) =>
    busy(e.target, async () => {
      const r = await api("POST", `/api/jobs/${id}/company`, { url: $("#company-url").value });
      $("#company-info").value = r.company_info;
      toast(`Fetched ${r.company_info.length} chars, review and trim it`);
    }),
  );
  el.querySelector(".card").addEventListener("click", async (e) => {
    const sent = e.target.closest("[data-sent]");
    if (!sent) return;
    const [kind, sid] = sent.dataset.sent.split(":");
    await api("PATCH", `/api/jobs/${id}`, { [kind === "resume" ? "sent_resume_id" : "sent_letter_id"]: sid });
    toast("Marked as sent");
    showJob(id);
    loadStats().catch(() => {});
  });
  $("#compare")?.addEventListener("click", () => {
    const sel = [...document.querySelectorAll("[data-pick]:checked")].map((x) => x.dataset.pick);
    if (sel.length !== 2) return toast("Tick exactly two resumes");
    window.open(`/compare.html?job=${id}&kind=resume&a=${sel[0]}&b=${sel[1]}`, "_blank");
  });
  $("#resumes").addEventListener("click", (e) => {
    const s = e.target.closest("[data-score]");
    if (s) busy(s, async () => {
      const r = await api("POST", `/api/resumes/${s.dataset.score}/score`);
      toast(`Judge ${r.scores.judge.overall}/10 · keywords ${Math.round(r.scores.coverage.score * 100)}%${neurons(r.usage)}`);
      showJob(id);
    });
  });
  $("#motivation").addEventListener("change", (e) => api("PATCH", `/api/jobs/${id}`, { motivation: e.target.value }));
  $("#letter").addEventListener("click", (e) =>
    busy(e.target, async () => {
      const out = await api("POST", `/api/jobs/${id}/cover-letter`, { motivation: $("#motivation").value });
      toast(`${out.stats.words} words${neurons(out.usage)}`);
      window.open(`/cover.html?id=${out.id}`, "_blank");
      showJob(id);
    }),
  );
  $("#tailor").addEventListener("click", (e) =>
    busy(e.target, async () => {
      const out = await api("POST", `/api/jobs/${id}/tailor`, { config: { mode: $("#mode").value, passes: +$("#passes").value } });
      toast(`${out.stats.bullets} bullets, ${out.stats.mustCovered}/${out.stats.mustTotal} must-haves${neurons(out.usage)}`);
      if (job.status === "saved") await api("PATCH", `/api/jobs/${id}`, { status: "tailored" }).catch(() => {});
      window.open(`/resume.html?id=${out.id}`, "_blank");
      showJob(id);
      loadJobs();
    }),
  );
}

const sentMark = (kind, rowId, job) =>
  job?.applied_at
    ? (kind === "resume" ? job.sent_resume_id : job.sent_letter_id) === rowId
      ? `<span title="This version was sent">✅</span>`
      : `<button class="icon" data-sent="${kind}:${rowId}" title="Mark this version as the one I sent">☐</button>`
    : "";

function resumeRow(r, job) {
  const errs = r.flags.filter((f) => f.level !== "info").length;
  const s = r.usage?.stats;
  const cov = r.scores?.coverage;
  const j = r.scores?.judge;
  return `<div class="row" style="padding:4px 0">${sentMark("resume", r.id, job)}<input type="checkbox" data-pick="${r.id}" style="width:auto" title="Select to compare">
    <a href="/resume.html?id=${r.id}" target="_blank">${esc(r.created_at)}</a>
    <span class="muted">${r.usage?.passes === 2 ? "polished" : "quick"} · ${r.mode}${s ? ` · ${s.mustCovered}/${s.mustTotal} must-haves` : ""}</span>
    <span class="pill">${errs} flag${errs === 1 ? "" : "s"}</span>
    ${cov ? `<span class="pill" title="Posting keywords you have that the resume uses">🔑 ${Math.round(cov.score * 100)}%</span>` : ""}
    ${j ? `<span class="pill" title="${esc(j.top_issues.join(" · "))}">⭐ ${j.overall}/10</span>` : `<button class="btn" data-score="${r.id}" title="Ask the judge model (~150 neurons)">Score</button>`}</div>`;
}

function letterRow(l, job) {
  const warns = l.flags.filter((f) => f.level !== "info").length;
  return `<div class="row" style="padding:4px 0">${sentMark("letter", l.id, job)}✉️ <a href="/cover.html?id=${l.id}" target="_blank">${esc(l.created_at)}</a>
    <span class="muted">${l.usage?.stats ? `${l.usage.stats.words} words` : ""}</span>
    <span class="pill">${warns} flag${warns === 1 ? "" : "s"}</span></div>`;
}

// ---------- experience bank ----------
let bank = { profile: null, roles: [], bullets: [] };

async function loadBank() {
  bank = await api("GET", "/api/state");
  renderProfile();
  renderRoles();
}

function renderProfile() {
  const p = bank.profile;
  const f = (k, label, v = p[k]) => `<div class="grow"><label>${label}</label><input data-p="${k}" value="${esc(v)}"></div>`;
  $("#profile").innerHTML = `<div class="row">${f("name", "Name")}${f("email", "Email")}${f("phone", "Phone")}${f("location", "Location")}</div>
    <div class="row" style="margin-top:8px">${f("headline", "Headline")}${f("links", "Links (comma separated)", p.links.join(", "))}</div>
    <div class="row" style="margin-top:8px">${f("skills", "All skills (comma separated)", p.skills.join(", "))}</div>`;
}
$("#profile").addEventListener("change", async () => {
  const v = (k) => $(`[data-p="${k}"]`).value;
  bank.profile = await api("PUT", "/api/profile", {
    name: v("name"), email: v("email"), phone: v("phone"), location: v("location"), headline: v("headline"),
    links: csv(v("links")), skills: csv(v("skills")),
  });
  toast("Profile saved");
});

function roleCard(r, bullets) {
  return `<div class="card" data-role="${r.id}">
    <div class="role-head">
      <div><label>Kind</label><select data-f="kind">${KINDS.map((k) => `<option ${k === r.kind ? "selected" : ""}>${k}</option>`).join("")}</select></div>
      <div><label>Title</label><input data-f="title" value="${esc(r.title)}"></div>
      <div><label>Organisation</label><input data-f="org" value="${esc(r.org)}"></div>
      <div><label>Start</label><input data-f="start" value="${esc(r.start)}" placeholder="2023-06"></div>
      <div><label>End</label><input data-f="end" value="${esc(r.end)}" placeholder="Present"></div>
      <button class="icon" data-delrole title="Delete role">✕</button>
    </div>
    <ul class="bullets">${bullets.map(bulletRow).join("")}</ul>
    <button class="btn" data-addbullet style="margin-top:6px">+ Bullet</button>
  </div>`;
}
const WEAK_AT = 3;
const bulletRow = (b) => {
  const w = bank.weak?.[b.id];
  const weak = w && w.score >= WEAK_AT;
  const tip = w ? (w.reasons.length ? `Coach: ${w.reasons.join(", ")}` : "Coach this bullet") : "Coach (save first)";
  return `<li data-bullet="${b.id}"><textarea data-b="text">${esc(b.text)}</textarea>
  <input class="skills" data-b="skills" placeholder="skills" value="${esc(b.skills.join(", "))}">
  <button class="icon coach-btn${weak ? " weak" : ""}" data-coach title="${esc(tip)}">🪄</button><button class="icon" data-delbullet title="Delete">✕</button></li>`;
};

// ---------- experience coach (D24) ----------
async function openCoach(li) {
  const id = li.dataset.bullet;
  li.nextElementSibling?.classList.contains("coach-panel") && li.nextElementSibling.remove();
  li.insertAdjacentHTML("afterend", `<li class="coach-panel" data-coachfor="${id}"><span class="muted">Thinking of questions…</span></li>`);
  const panel = li.nextElementSibling;
  try {
    const q = await api("POST", `/api/bullets/${id}/coach/questions`);
    if (!q.questions.length) {
      panel.innerHTML = `<span class="muted">Looks strong already.</span> <button class="icon" data-coachclose>✕</button>`;
      return;
    }
    panel.innerHTML = `<div class="coach-qs">${q.questions
      .map((x, i) => `<label title="${esc(x.why)}">${esc(x.question)}</label><input data-q="${i}" data-question="${esc(x.question)}" placeholder="skip if unsure">`)
      .join("")}</div>
      <div class="row" style="margin-top:6px"><button class="btn primary" data-coachrewrite>Rewrite</button><button class="btn" data-coachclose>Cancel</button>
      <span class="muted">Only your answers can add facts.</span></div>`;
    panel.querySelector("input")?.focus();
  } catch (err) {
    panel.innerHTML = `<span class="flag error">${esc(err.message)}</span> <button class="icon" data-coachclose>✕</button>`;
  }
}

async function coachRewrite(panel, btn) {
  const id = panel.dataset.coachfor;
  const answers = [...panel.querySelectorAll("[data-q]")].map((i) => ({ question: i.dataset.question, answer: i.value }));
  await busy(btn, async () => {
    const r = await api("POST", `/api/bullets/${id}/coach/rewrite`, { answers });
    panel.dataset.text = r.text;
    panel.dataset.skills = r.skills.join(", ");
    const flags = r.flags.filter((f) => f.level !== "info");
    panel.querySelector(".coach-result")?.remove();
    panel.insertAdjacentHTML("beforeend", `<div class="coach-result">
      <div class="before">${esc(r.before)}</div><div class="after">${esc(r.text)}</div>
      ${flags.length ? `<div class="flags">${flags.map((f) => `<div class="flag warn">⚠ ${esc(f.message)}</div>`).join("")}</div>` : ""}
      <div class="row" style="margin-top:6px"><button class="btn primary" data-coachaccept>${flags.length ? "Accept anyway" : "Accept"}</button>
      <span class="muted">weakness ${bank.weak?.[id]?.score ?? "?"} → ${r.weakness_after.score}</span></div></div>`);
  });
}

async function coachAccept(panel) {
  const li = panel.previousElementSibling;
  const card = li.closest("[data-role]");
  $('[data-b="text"]', li).value = panel.dataset.text;
  if (panel.dataset.skills) $('[data-b="skills"]', li).value = panel.dataset.skills;
  await api("PUT", `/api/bullets/${li.dataset.bullet}`, { role_id: card.dataset.role, text: panel.dataset.text, skills: csv($('[data-b="skills"]', li).value) });
  panel.remove();
  toast("Bullet improved");
  const state = await api("GET", "/api/state");
  bank.weak = state.weak;
  const btn = $("[data-coach]", li);
  btn.classList.toggle("weak", (bank.weak[li.dataset.bullet]?.score ?? 0) >= WEAK_AT);
  updateBankCount();
}

function updateBankCount() {
  const weak = bank.bullets.filter((b) => (bank.weak?.[b.id]?.score ?? 0) >= WEAK_AT).length;
  $("#bank-count").textContent = `${bank.roles.length} roles · ${bank.bullets.length} bullets${weak ? ` · 🪄 ${weak} to coach` : ""}`;
}

function renderRoles() {
  $("#roles").innerHTML = bank.roles.map((r) => roleCard(r, bank.bullets.filter((b) => b.role_id === r.id))).join("");
  updateBankCount();
}

const newId = (p) => `${p}_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;

$("#add-role").addEventListener("click", async () => {
  const r = await api("PUT", `/api/roles/${newId("r")}`, { kind: "job", title: "New role", sort: bank.roles.length });
  bank.roles.push(r);
  renderRoles();
});

$("#roles").addEventListener("change", async (e) => {
  const card = e.target.closest("[data-role]");
  if (e.target.closest(".coach-panel")) return;
  const li = e.target.closest("[data-bullet]");
  if (li) {
    const text = $('[data-b="text"]', li).value.trim();
    if (!text) return;
    await api("PUT", `/api/bullets/${li.dataset.bullet}`, { role_id: card.dataset.role, text, skills: csv($('[data-b="skills"]', li).value) });
    toast("Bullet saved");
    return;
  }
  if (card) {
    const role = bank.roles.find((r) => r.id === card.dataset.role);
    card.querySelectorAll(".role-head [data-f]").forEach((i) => (role[i.dataset.f] = i.value));
    await api("PUT", `/api/roles/${role.id}`, role);
    toast("Role saved");
  }
});

$("#roles").addEventListener("click", async (e) => {
  const card = e.target.closest("[data-role]");
  const panel = e.target.closest(".coach-panel");
  if (e.target.closest("[data-coach]")) return openCoach(e.target.closest("[data-bullet]"));
  if (panel && e.target.closest("[data-coachclose]")) return panel.remove();
  if (panel && e.target.closest("[data-coachrewrite]")) return coachRewrite(panel, e.target.closest("button"));
  if (panel && e.target.closest("[data-coachaccept]")) return coachAccept(panel);
  if (e.target.closest("[data-addbullet]")) {
    $(".bullets", card).insertAdjacentHTML("beforeend", bulletRow({ id: newId("b"), text: "", skills: [] }));
  } else if (e.target.closest("[data-delbullet]")) {
    const li = e.target.closest("[data-bullet]");
    await api("DELETE", `/api/bullets/${li.dataset.bullet}`);
    li.remove();
  } else if (e.target.closest("[data-delrole]") && confirm("Delete this role and its bullets?")) {
    await api("DELETE", `/api/roles/${card.dataset.role}`);
    loadBank();
  }
});

// ---------- import ----------
let proposal = null;

$("#split").addEventListener("click", (e) =>
  busy(e.target, async () => {
    const { data, usage } = await api("POST", "/api/import/split", { text: $("#import-text").value });
    proposal = data;
    renderProposal();
    toast(`Found ${data.roles.length} roles${neurons(usage)}`);
  }),
);

function renderProposal() {
  const roles = proposal.roles
    .map(
      (r, ri) => `<div class="card" data-pr="${ri}"><div class="row"><input type="checkbox" checked data-keep style="width:auto">
      <select data-f="kind" style="width:110px">${KINDS.map((k) => `<option ${k === r.kind ? "selected" : ""}>${k}</option>`).join("")}</select>
      <input data-f="title" value="${esc(r.title)}" class="grow"><input data-f="org" value="${esc(r.org)}" class="grow">
      <input data-f="start" value="${esc(r.start)}" style="width:90px"><input data-f="end" value="${esc(r.end)}" style="width:90px"></div>
      <ul class="bullets">${r.bullets
        .map((b) => `<li><input type="checkbox" checked data-keepb style="width:auto"><textarea data-b="text">${esc(b.text)}</textarea><input class="skills" data-b="skills" value="${esc(b.skills.join(", "))}"></li>`)
        .join("")}</ul></div>`,
    )
    .join("");
  const p = proposal.profile || {};
  $("#import-review").innerHTML = `<div class="card"><b>Review</b> <span class="muted">Untick anything wrong, edit text, then save. Profile fields only fill blanks.</span>
    <div class="muted" style="margin-top:6px">${esc([p.name, p.email, p.location].filter(Boolean).join(" · "))}${p.skills?.length ? ` · ${p.skills.length} skills` : ""}</div>
    <div class="row" style="margin-top:8px"><button class="btn primary" id="commit">Save to experience bank</button></div></div>${roles}`;
  $("#commit").addEventListener("click", (e) =>
    busy(e.target, async () => {
      const roles = [...document.querySelectorAll("[data-pr]")]
        .filter((c) => $("[data-keep]", c).checked)
        .map((c) => {
          const r = Object.fromEntries([...c.querySelectorAll("[data-f]")].map((i) => [i.dataset.f, i.value]));
          r.bullets = [...c.querySelectorAll("li")]
            .filter((li) => $("[data-keepb]", li).checked)
            .map((li) => ({ text: $('[data-b="text"]', li).value, skills: csv($('[data-b="skills"]', li).value) }));
          return r;
        });
      const out = await api("POST", "/api/import/commit", { profile: proposal.profile, roles });
      toast(`Saved ${out.bullets} bullets`);
      $("#import-review").innerHTML = "";
      $("#import-text").value = "";
    }),
  );
}

loadJobs();
