// Blind side-by-side pick (DESIGN.md D22): sides are shuffled and versions hidden until I choose.
import { renderResume } from "./resume.js";
import { renderLetter } from "./cover.js";

const q = new URLSearchParams(location.search);
const kind = q.get("kind") === "letter" ? "letter" : "resume";
const ids = [q.get("a"), q.get("b")];
const flip = Math.random() < 0.5;
const [leftId, rightId] = flip ? [ids[1], ids[0]] : ids;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const path = (id) => (kind === "resume" ? `/api/resumes/${id}` : `/api/cover-letters/${id}`);
const [L, R] = await Promise.all([leftId, rightId].map((id) => fetch(path(id)).then((r) => r.json())));
const render = (d) => (kind === "resume" ? renderResume(d).page : renderLetter(d).page);
document.getElementById("L").innerHTML = render(L);
document.getElementById("R").innerHTML = render(R);

const meta = (d) => {
  const row = kind === "resume" ? d.resume : d.letter;
  const j = row.scores?.judge;
  return `${esc(row.prompt_version)}${row.mode ? ` · ${esc(row.mode)}` : ""}${row.usage?.passes === 2 ? " · polished" : ""}${j ? ` · judge ${j.overall}/10` : ""}`;
};

document.querySelectorAll("[data-w]").forEach((b) =>
  b.addEventListener("click", async () => {
    const w = b.dataset.w;
    // Store relative to the original a/b order, not the shuffled sides.
    const winner = w === "tie" ? "tie" : (w === "L") !== flip ? "a" : "b";
    await fetch("/api/preferences", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job_id: q.get("job"), kind, a_id: ids[0], b_id: ids[1], winner }) });
    document.querySelectorAll("[data-w]").forEach((x) => (x.disabled = true));
    b.classList.add("main");
    document.getElementById("mL").innerHTML = meta(L);
    document.getElementById("mR").innerHTML = meta(R);
    document.getElementById("q").textContent = "Saved. Versions revealed:";
  }),
);
