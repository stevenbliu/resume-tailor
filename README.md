# Resume Tailor

Personal tool: keep every piece of experience in one bank, paste a job posting, get a one-page
resume tailored to it where every line traces back to the bank. Runs on Cloudflare's free tier
(Workers + D1 + Workers AI). Design and decisions: [docs/DESIGN.md](docs/DESIGN.md). Queue: [TODO.md](TODO.md).

## Run locally

```sh
npm install
npm run db:migrate:local
npm run dev            # http://localhost:8787
```

Workers AI calls always go to Cloudflare (they use your daily free allowance, ~10k neurons).

1. **Import**: paste old resumes / LinkedIn text → review the split → save.
2. **Experience**: fix anything by hand; profile skills list lives here.
3. **Jobs**: paste a posting → "Read posting" → "Tailor resume" → print to PDF from the resume page.
   Check the "Gaps" and "Check these" panel before sending.
4. **Cover letter**: on the job, optionally write why you want it (your words are the only source for
   "why you"), then "Write cover letter". It uses the newest resume's bullets.

## Test

```sh
npm test               # unit tests, no network
npm run typecheck
```

## My experience bank

`data/bank.json` is my real experience bank (roles, bullets, skills). With the app running (`npm run dev`),
`npm run seed` loads it, replacing whatever roles and bullets are in the local database. To use the app for
yourself, replace that file with your own or start empty and use the Import tab.

## Headless UI checks

With the eval server running (`npm run dev:eval`), `npm run e2e` drives system Chrome headless (GPU flags)
through the coach, one-page fit, skill groups, company-info letter and outcome tracking. ~60 neurons per run.
`node --experimental-strip-types e2e/ui.ts --only coach,fit` runs a subset.

## Eval (compare models / retrieval modes)

Uses a fictional person (`eval/fixtures/bank.json`) and 8 postings (`eval/fixtures/jobs.json`)
in a separate local database, so your real data is never touched.

```sh
npm run dev:eval       # terminal 1: eval server on :8788
node --experimental-strip-types eval/run.ts --models gemma,glm,gptoss --modes retrieve,full --budget 4000
node --experimental-strip-types eval/run.ts --models gemma --modes retrieve --cover   # + cover letters
```

Results go to `eval/results/` (gitignored) plus a summary table.
