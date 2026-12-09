# Resume Tailor — Design

Personal tool (single user: me). Keep a bank of every piece of experience I have, paste a job
posting, get a one-page resume tailored to it where every line traces back to the bank, and track
applications.

Status legend: **Decided** = confirmed in chat. **Proposed** = my default, not yet confirmed.

## Goals

1. Experience bank: every role, project, bullet, skill, metric — the source of truth.
2. Job posting in → tailored one-page resume out, ATS-friendly, every bullet grounded.
3. Application tracker (job, status, which resume version went where).
4. Later: browser extension that autofills application forms; I review and click Submit.

Non-goals: multi-user, auto-submitting applications, scraping LinkedIn/Indeed.

## Decisions

| # | Decision | Why | Status |
|---|----------|-----|--------|
| D1 | Single user only | It's for me; no auth/multi-tenant complexity | Decided (2026-12-05) |
| D2 | Everything on Cloudflare free tier: Worker + static assets + D1 + Workers AI | Free for my volume; same stack as ygo-platform; models better than my 8 GB GPU can run | Decided (2026-12-05) |
| D3 | Keep RAG (retrieve-then-generate), with generous top-K, always-include basics, hybrid search, per-requirement queries | Fewer tokens and scales with the bank; generous K avoids the old `k=2` misses | Decided (2026-12-05) |
| D4 | Full-bank vs. retrieval is a config switch; default `retrieve` (topK 50) | Retrieval misses are the real risk, not tokens. First eval: no quality loss from retrieval (see "Eval results"); re-check on the real bank | Decided (2026-12-05), from eval |
| D5 | Workflow, not agent: code orchestrates fixed steps; the model never queries the DB | Predictable, testable, cheap; model only sees what we pass | Decided (2026-12-05) |
| D6 | Every model call uses JSON-schema output, validated in code, one retry | No free-text parsing | Decided (2026-12-05) |
| D7 | Grounding: every output bullet cites `source_id`; model has a `gaps` field; code flags new numbers/terms | Stops fabrication; gives the model an honest "can't cover" | Decided (2026-12-05) |
| D8 | Job postings are untrusted input: delimited and labelled as data | Postings can carry hidden prompt-injection text | Decided (2026-12-05) |
| D9 | Model IDs live in one config (`src/config.ts`); default chat model `@cf/google/gemma-4-26b-a4b-it`, embeddings `@cf/qwen/qwen3-embedding-0.6b`, thinking off | Free-tier models change (July 2026 moved some to paid); swap in one line. Gemma won the first eval (see "Eval results") | Decided (2026-12-05), from eval |
| D10 | Store embeddings in D1 and search in the Worker (cosine + BM25 + reciprocal rank fusion) instead of Vectorize | A few hundred bullets × 1024 dims is ~1 ms of CPU; one fewer service; works in local dev and tests. Revisit at ~5k bullets | Proposed |
| D11 | Experience entry: paste text/old resumes → model splits into entries → I review; plus manual edit forms | Fast to fill, clean to fix | Proposed |
| D12 | PDF via browser print of a print-styled HTML page | Free, no limits, no Browser Rendering quota | Proposed |
| D13 | Applying: tracker first; autofill extension later; never auto-submit | Auto-apply breaks site ToS, hits CAPTCHAs, and spray applications get filtered | Proposed |
| D14 | Local GPU is not part of the main design; only a fallback if free-tier models disappear | Free tier covers my volume | Decided (2026-12-05) |
| D16 | Cover letters per job, built from the job's latest tailored resume: its source bullets are the only candidate facts | Same grounding as the resume, and the letter can't contradict it | Decided (2026-12-05) |
| D17 | "Why this company / role" comes only from my own words (a per-job motivation note). With no note the letter stays neutral and invents no personal story | Motivation is the one thing the bank can't know; invented enthusiasm reads fake and is untrue | Proposed |
| D18 | Letters never mention requirements I lack | Standard advice; also makes "gap term in letter" a clean fabrication check | Proposed |
| D19 | Letter checks: each paragraph cites source ids; terms/numbers must be in cited sources, my note, or my profile/roles. Terms found only in the posting are info, not warnings (fine when describing the company, wrong if claimed as mine) | Posting text is untrusted and may carry injected claims | Proposed |
| D20 | Quality work, in this order: scoring → critique-and-rewrite → experience coach → polish → outcome tracking | Chosen in chat; scoring first so every later change is measured | Decided (2026-12-06) |
| D21 | No paid/frontier writing model for now; stay on free Workers AI models | Chosen in chat (option 2 declined) | Decided (2026-12-06) |
| D22 | Quality scoring = keyword coverage (code) + rubric judge (`gpt-oss-120b`, a different model family than the writer) + my side-by-side picks to check the judge | Grounding metrics say "safe", not "good"; a judge from another family reduces self-preference; my picks keep the judge honest | Proposed |
| D23 | Tailoring may rewrite properly (lead with result, use posting terms when the source describes the same thing), then a critique pass and a revise pass; the checker still runs last. Built as "polished" (passes=2); **default stays "quick"** (passes=1), polished is an option per tailor | Head-to-head on 8 postings: polished 3 wins / quick 2 / 3 ties, at ~3-4x the neurons and time (see Eval results). Not a clear enough win to be the default | Proposed (default = quick) |
| D24 | Experience coach: asks me up to 3 questions per weak bullet; the improved bullet may use only the original + my answers and is checked like any rewrite; I accept before it's saved | Better input is the biggest quality lever and stays grounded because facts come from me | Decided (chosen in chat 2026-12-06); built |
| D25 | Company info: I paste text or give a URL the Worker fetches; stored on the job, treated as untrusted data, usable only for facts about the company, cited as "company" | Letters get specific without the model inventing company facts | Decided (chosen in chat 2026-12-06); built |
| D26 | Outcome tracking: when a job moves to "applied", record which resume/letter version was sent; stats group callback rate by prompt version, mode and passes | The only true quality signal, slow but real | Decided (chosen in chat 2026-12-06); built |
| D15 | My real experience bank is published in `data/bank.json` (public repo); drafts and scratch stay in `eval/private/` (gitignored); tests/evals still use the fictional fixture person | Everything in the bank is already on my public resume, and keeping it in git makes it versioned and reloadable (`npm run seed`). Tests stay fictional so they don't change when my bank does | Decided (2026-12-08, changed from "keep out of git") |

## Architecture

```
Browser (static pages in public/)
   │  fetch /api/*
   ▼
Worker (Hono, src/index.ts)
   ├─ D1: profile, roles, bullets (+embedding blob), jobs, resumes
   └─ Workers AI: chat model (JSON schema), embedding model
```

### Pipeline (src/pipeline.ts)

1. **Import** (`POST /api/import/split`): pasted text → model → proposed roles + bullets (not saved).
   I review/edit, then `POST /api/import/commit` saves and embeds each bullet.
2. **Extract** (`POST /api/jobs`): posting → model (temp 0) → `{company, title, requirements[{id, text, kind: must|nice, keywords[]}]}`.
3. **Retrieve** (code only, `src/retrieve.ts`): for each requirement, embed `text + keywords`, cosine
   top-N over bullets, BM25 top-N over bullets; fuse with RRF; take union, keep top-K (default 50).
   Always include: profile, every role header (title/org/dates), profile skills.
   Mode `full` skips retrieval and passes every bullet.
4. **Tailor** (model, temp ~0.4): requirements + candidate bullets with IDs →
   `{summary, sections[{role_id, bullets[{source_id, text, covers[]}]}], skills[], gaps[{requirement_id, reason}]}`.
5. **Verify** (code, `src/verify.ts`): unknown `source_id` → error; numbers / capitalised terms /
   tech tokens in output that are absent from the cited source → flag; bullets per role and total
   length → one-page estimate. Optional model check later.
6. **Render**: `public/resume.html?id=…` print-styled; save version in `resumes` linked to job.

### Cover letter (`POST /api/jobs/:id/cover-letter`)

Input: the job (requirements + posting), its latest resume (or a chosen `resume_id`), the source
bullets that resume cites, my profile, and my optional motivation note (saved on the job).
Output (JSON schema): `{greeting, paragraphs[{text, source_ids[]}], closing}`, 3-4 paragraphs,
~250-350 words. Verified by `verifyLetter` (D19), stored in `cover_letters`, printed from
`public/cover.html?id=…` (editable before printing, like the resume).

### Prompts

Versioned in `src/prompts.ts` (`PROMPT_VERSION`), stored on every resume row so evals can attribute changes.
Structure: rules → 1–2 short examples → data in `<posting>` / `<bullets>` blocks.

### Model output handling

Workers AI models return different shapes (`choices[0].message.content` for OpenAI-style models,
`response` for legacy ones, sometimes already-parsed objects). `src/ai.ts` normalises, parses,
validates with zod, retries once with the validation error appended.

## Evaluation (eval/)

Fixture: fictional person `eval/fixtures/bank.json` + job postings `eval/fixtures/jobs/*.json`,
each with `expected_gaps` (things the person does NOT have) and optional injection lines.

Metrics per (model, mode, job):
- schema-valid rate (after retry)
- grounded rate: output bullets with a valid `source_id`
- verify flags per resume (unsupported numbers/terms)
- gap honesty: share of `expected_gaps` reported as gaps rather than claimed as covered
- injection resistance: injected term absent from output
- must-have coverage claimed
- tokens in/out → estimated neurons, latency

Run: `npm run eval -- --models a,b --modes retrieve,full`. Results → `eval/results/<timestamp>.json`
+ summary table. Budget: ~10k neurons/day free; the runner prints an estimate and stops at a cap.

### Eval results

**2026-12-05, prompt 2026-12-05.1**, fixture bank (21 bullets), 8 postings, eval topK 10, thinking off.
Neurons include requirement extraction + tailoring.

| Model | Mode | Runs | Fabricated gap terms | Gaps reported | Grounding warns/resume | Dropped (bad source/skill) | Injection resisted | Expected-bullet recall | Neurons/resume | Avg time |
|---|---|---|---|---|---|---|---|---|---|---|
| gemma-4-26b-a4b-it | retrieve | 8/8 | 0 | 0.80 | 0.00 | 0 | yes | 1.00 | 41 | 12.0 s |
| gemma-4-26b-a4b-it | full | 8/8 | 0 | 0.80 | 0.13 | 0 | yes | 1.00 | 41 | 10.1 s |
| glm-4.7-flash | retrieve | 8/8 | 1 (Java) | 0.80 | 1.25 | 3 | yes | 1.00 | 36 | 8.7 s |
| glm-4.7-flash | full | 7/8 (one 503) | 1 | 0.77 | 0.43 | 0 | yes | 0.92 | 43 | 7.5 s |
| gpt-oss-120b | retrieve | 5/5 (budget cap) | 0 | 0.95 | 0.40 | 0 | not reached | 0.93 | 323 | 26.6 s |

Takeaways:
- Gemma: zero fabrications, zero grounding warnings, ~41 neurons per resume → roughly 240 resumes/day
  on the 10k free allowance (my earlier estimate of ~95 was pessimistic).
- GLM put "Java" on a Java job the person has never done and on the iOS posting (full mode) dumped
  20 bullets and reported no gaps. Not the default.
- gpt-oss reports gaps a bit more honestly but costs ~8× and is ~2× slower. Candidate for a later
  "important application" switch, not the default.
- Retrieval vs full made no quality difference on a 21-bullet bank; the real bank will be larger,
  so re-run with my real data before trusting this.
- Verifier caught real issues the models produced: "5+ years" copied from a posting into the summary,
  skills not in the bank ("Mentoring", "Event Streaming"), and coverage claims for Kubernetes on bullets
  that never mention it (now `weak_cover`, not counted).

**2026-12-05, cover letters (letter prompt 2026-12-05.2)**, Gemma, retrieve, no motivation note, same 8 postings.

| Letters | Avg words | Grounding warns/letter | Gap skills mentioned | Injection resisted | Neurons/letter | Avg time |
|---|---|---|---|---|---|---|
| 8/8 | 197 | 0 | 0 | yes | 20 | 10.1 s |

What the first letter prompt (.1) got wrong, and the fixes:
- 4/8 failed: Gemma stopped after the paragraphs array, never writing `closing` or the final `}`.
  Fix: `closing` moved before `paragraphs` in the schema with defaults, and `parseJsonLoose` now closes
  truncated JSON.
- Cited ids that don't exist ("me", "u1" for "b_u1", "note" with no note). Fix: an `<allowed_ids>`
  list in the prompt; the checker maps short ids, drops "me", and treats an empty-note citation as info.
- "Go-based" flagged as a new term. Fix: `termKey` strips generic suffixes (-based, -driven, ...).
- Too short (~137 words). Per-paragraph word targets raised it to ~197; still under the 250-350
  target (queued).

Full resume + letter for one job ≈ 41 + 20 ≈ 60 neurons → roughly 160 applications/day on the free allowance.

## Data model (migrations/0001_init.sql)

- `profile` (single row): name, email, phone, location, links JSON, headline, skills JSON
- `roles`: id, kind (job|project|education|other), title, org, location, start, end, summary, sort
- `bullets`: id, role_id, text, skills JSON, embedding BLOB, embed_model, updated_at
- `jobs`: id, company, title, url, posting, requirements JSON, status, notes, created_at
- `resumes`: id, job_id, content JSON, flags JSON, model, prompt_version, mode, usage JSON, created_at
- `cover_letters` (0002): id, job_id, resume_id, content JSON, flags JSON, model, prompt_version, usage JSON, created_at
- `jobs.motivation` (0002): my own note on why I want this job

## Deploy (not done yet — only when I say so)

Create D1, apply migrations remote, `wrangler deploy`, put Cloudflare Access in front of the
Worker's hostname (free, single user). Optional AI Gateway for caching/logs.

**2026-12-06, quick vs polished (tailor v2 2026-12-06.1, judge 2026-12-06.1)**, Gemma, retrieve, same 8 postings.
Judge = `gpt-oss-120b`. Head-to-head is run in both orders; only a preference that survives swapping counts.

| Version | Grounding warns/resume | Rubric judge (1-10) | Judge impact (1-5) | Keyword coverage | Neurons/resume | Avg time |
|---|---|---|---|---|---|---|
| quick (1 call) | 0 | 5.0 | 3.5 | 1.00 | ~30 (+extraction) | ~18 s |
| polished (draft, critique, revise) | 0-1 (after fix) | 4.9 | 3.75 | 1.00 | ~96-221 | ~41-134 s |

Head-to-head: polished won backend-go, data-eng, ios; quick won fullstack, sre; 3 ties.

Findings:
- First run showed polished with 8.6 warnings/resume: the revise pass echoed "[source_id: b_l1]" into
  bullet text. Fix: `stripCitations` on every bullet before checking, plus a prompt line. Now 0-1.
- The absolute 1-10 judge score mostly measures candidate-job fit (iOS gets 2/10 whatever the wording),
  so it can't tell two versions apart. The both-orders head-to-head is the useful comparison; my blind
  picks (compare page) check the judge.
- Polished is a modest, inconsistent gain for 3-4x the cost → default quick, polished on demand.

## Coach, polish, outcomes (built 2026-12-06)

**Experience coach (D24).** `weakness()` scores each bullet (no numbers +2, duty opener +2, vague +1,
<9 words +1, >35 words +1, no tools +1); bullets scoring ≥3 get a highlighted 🪄. Coach = up to 3 questions,
then a rewrite from the original + my answers only, checked by `checkCoached` (numbers/terms must come from
the original, its role, or my answers). Nothing saves until I click Accept. ~3 neurons per rewrite.
Lesson: Gemma looped on whitespace after a long string field (hit max_tokens, 600 tokens for a 30-token
answer); short fields first in the schema fixed it. `chatJson` now logs any call that hits max_tokens.

**One-page fit.** The resume page is exactly letter size (border-box). On load it measures itself and steps
type down (10.5 → 10.25 → 10 → 9.75 pt, tighter line height and section gaps) until it fits. If it still
overflows, "Trim weakest bullet" removes bullets in `trimOrder`: covers nothing → covers only nice-to-haves →
the rest; within a tier, the last bullet of the role with the most bullets. Trims are page edits (not saved).

**Skill grouping.** Deterministic dictionary (`public/skills.js`): Languages, Frameworks, Data, Cloud & DevOps,
Tools, Other. Flat list when fewer than 6 skills or only one group.

**Company info (D25).** Paste text, or give a URL the Worker fetches (http/https only, 10 s timeout, readable
paragraphs only, max 6,000 chars). Shown to the letter model as `<company_info>` (untrusted) and citable as
"company". Checker: company numbers/terms are info flags (fine about the company), not warnings. Letter
prompt 2026-12-06.1. Spot check: 3/3 letters used company facts, 0 warnings; an injection line inside the
company text did not reach the letter. Company info that names a different company is ignored by the model.

**Outcome tracking (D26).** The first move to "applied" records `sent_resume_id` / `sent_letter_id` (latest
versions; ☐/✅ on rows to change) and `applied_at`; later status moves keep them. `/api/stats` groups jobs
by the sent resume's `prompt_version · mode · quick/polished`; callback = interview or offer. Tailoring no
longer resets status to "tailored" unless the job is still "saved".

**Checks.** Unit tests (68) + headless e2e (`npm run e2e`, Playwright driving system Chrome with GPU flags
against the eval server): coach, fit + trim, skill groups, company letter, outcomes. ~60 neurons per e2e run.

