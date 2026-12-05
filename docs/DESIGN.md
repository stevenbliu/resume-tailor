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
| D4 | Full-bank vs. retrieval is a config switch; the eval decides the default | Retrieval misses are the real risk, not tokens | Decided (2026-12-05) |
| D5 | Workflow, not agent: code orchestrates fixed steps; the model never queries the DB | Predictable, testable, cheap; model only sees what we pass | Decided (2026-12-05) |
| D6 | Every model call uses JSON-schema output, validated in code, one retry | No free-text parsing | Decided (2026-12-05) |
| D7 | Grounding: every output bullet cites `source_id`; model has a `gaps` field; code flags new numbers/terms | Stops fabrication; gives the model an honest "can't cover" | Decided (2026-12-05) |
| D8 | Job postings are untrusted input: delimited and labelled as data | Postings can carry hidden prompt-injection text | Decided (2026-12-05) |
| D9 | Model IDs live in one config (`src/config.ts`); start with `@cf/google/gemma-4-26b-a4b-it` + `@cf/qwen/qwen3-embedding-0.6b` | Free-tier models change (July 2026 moved some to paid); swap in one line | Decided (2026-12-05); default model chosen by eval |
| D10 | Store embeddings in D1 and search in the Worker (cosine + BM25 + reciprocal rank fusion) instead of Vectorize | A few hundred bullets × 1024 dims is ~1 ms of CPU; one fewer service; works in local dev and tests. Revisit at ~5k bullets | Proposed |
| D11 | Experience entry: paste text/old resumes → model splits into entries → I review; plus manual edit forms | Fast to fill, clean to fix | Proposed |
| D12 | PDF via browser print of a print-styled HTML page | Free, no limits, no Browser Rendering quota | Proposed |
| D13 | Applying: tracker first; autofill extension later; never auto-submit | Auto-apply breaks site ToS, hits CAPTCHAs, and spray applications get filtered | Proposed |
| D14 | Local GPU is not part of the main design; only a fallback if free-tier models disappear | Free tier covers my volume | Decided (2026-12-05) |
| D15 | Real personal data stays out of git (`eval/private/` gitignored); tests/evals use a fictional fixture person | Repo hygiene even though the repo is private | Proposed |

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

## Data model (migrations/0001_init.sql)

- `profile` (single row): name, email, phone, location, links JSON, headline, skills JSON
- `roles`: id, kind (job|project|education|other), title, org, location, start, end, summary, sort
- `bullets`: id, role_id, text, skills JSON, embedding BLOB, embed_model, updated_at
- `jobs`: id, company, title, url, posting, requirements JSON, status, notes, created_at
- `resumes`: id, job_id, content JSON, flags JSON, model, prompt_version, mode, usage JSON, created_at

## Deploy (not done yet — only when I say so)

Create D1, apply migrations remote, `wrangler deploy`, put Cloudflare Access in front of the
Worker's hostname (free, single user). Optional AI Gateway for caching/logs.
