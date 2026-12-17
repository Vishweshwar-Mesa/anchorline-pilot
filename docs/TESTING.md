# Testing

How the pilot is tested, mapped to the seven test types in Atlassian's guide
"The different types of software testing" (atlassian.com/continuous-delivery/different-types-of-software-testing),
plus its advice on exploratory testing and on testing for bad data and misuse.

Every automated check runs in CI (`.github/workflows/ci.yml`) on every push. A change that fails any of them does not deploy.

## One command per type

| Atlassian type | What it means here | Where | Command | Runs |
|---|---|---|---|---|
| 1. Unit | One function at a time: config validator, scoring, pace controller, kill switches, prefilter, email helpers, LLM cost ceiling, privacy filter, schedule windows | `tests/units.test.ts` | `npm test` | CI, every push |
| 2. Integration | The real migration and Postgres store against a real Postgres engine (PGlite); every eval again on Postgres instead of memory | `tests/postgres.int.test.ts`, `EVAL_STORE=pglite` | `npm test`, `npm run evals` | CI, every push |
| 3. Functional | Business rules checked on output: 10% cap, cash floor, hold limit, email trust, condition changes, truthful reports, kill switches, learning loop | `evals/pilot.eval.test.ts` (Input / Expected / Assertion / Severity, see `evals/EVALS.md`) | `npm run evals` | CI, every push (deploy gate) |
| 4. End-to-end | A whole pilot day through the real jobs: news, decide, report email, fill, stop exit, settle, trust update. Fails if any stage is missing | `scripts/replay-day.ts` | `npm run replay` | CI, every push |
| 5. Acceptance | The brief's requirements, each tied to tests below, plus live evidence from the paper account | this file, section "Acceptance matrix" | all of the above | CI and live |
| 6. Performance | A heavy morning (600 news items, 6 tradable names, 300 unknown tickers) through the real decide job: time budget, no endless loop, entry ceiling, cap, LLM item cap, no double order. Live page response times are checked by the smoke test | `evals/pilot.eval.test.ts` "performance and load", `scripts/smoke.mjs` | `npm run evals`, `npm run smoke` | CI; after each deploy |
| 7. Smoke | Read-only checks against the deployed site: every page opens (home, Karthik, owner, committee, 14 families, admin pages, demo, health), no secret or school address in the HTML, unknown pages give 404, job endpoints without the secret give 401, every response inside 10 s | `scripts/smoke.mjs`, `.github/workflows/smoke.yml` | `npm run smoke` | after each production deploy, every 6 h, on demand |

Also in CI: `npm run lint` (typecheck, live-host grep, secret grep), `npm run build` (every page must render),
and a maker-checker eval by a second model when its key is set.

## Acceptance matrix (brief requirement -> proof)

| Brief requirement | Automated proof | Live evidence (paper account) |
|---|---|---|
| Every trade tied to a specific news event, with a written reason and source | evals "news evidence rules"; "client_order_id contains the trade id"; units "report rejection categories" | each row on `/karthik` and `/committee` shows headline, source link, reason |
| Each stock sold within 3 trading days | evals "hold limit", "1-day hold", "final day", "final-flatten resilience" | 16 Dec: 7 bought at the open, all 7 sold the same day |
| No more than 10% in one stock | evals "position cap (10%)", "performance and load" | 16 Dec positions were 5% to 7.5% each |
| Never run out of cash | evals "cash floor" | about 44% invested at the peak on 16 Dec |
| Source trust learned from results | evals "learning loop"; replay asserts the trust drop after a loss | settle on 16 Dec updated trust; see `/admin/sources` |
| Follow Karthik's verified emails; ignore everyone else | evals "email trust" (spoofed, unaligned DKIM, forged header), "condition-change emails" (applied, NOT applied, ambiguous, over-ceiling) | conditions v1 to v3 in `config_versions` |
| Evening report before every US open, also on quiet days | evals "reports and truthful outcomes" ("quiet day still sends a report ... and why"), "late or early scheduler triggers" | reports sent to Karthik on 15 and 16 Dec |
| Dashboards: Karthik, a family's own share, Mr Anand | smoke test opens each; units "public dashboard privacy", "server pages never pass functions to client components" | live URLs below |
| A link that opens | smoke test, after each deploy and every 6 h | `npm run smoke`: 32/32 on 17 Dec |
| Paper account only | evals "paper-only"; lint live-host grep | only the paper host is in the code |
| Safety stops | evals "kill switches", "daily-loss switch with a flat book" | 16 Dec day loss 0.59%, under the 2% stop |
| Runs on its own and recovers | evals "idempotent jobs", "late or early scheduler triggers", "self-repair supervisor", "database retry only where it is safe" | 16 Dec late GitHub triggers refused by the time windows |

## Testing for bad data and misuse (Atlassian: "a good testing suite should try to break your app")

- Bad model output: non-JSON, wrong schema, unsure answers. Rejected, nothing traded (evals "news injection", "garbage").
- Prompt injection in news text: flagged and never traded (evals "news injection").
- Spoofed or forged email: never acted on (evals "email trust").
- Requests above the hard ceilings, margin, shorting: NOT applied and said so (evals "condition-change emails").
- Duplicate and late scheduler triggers: no second order, nothing out of hours (evals "idempotent jobs", "late or early scheduler triggers").
- Unauthorised job calls, unknown pages: 401 and 404 (smoke test).
- Secrets: CI greps for key shapes and the live host; the smoke test scans the live HTML.

## Exploratory session (17 Dec 2026, under 2 hours, scope: test tooling and live site)

Scope: can every documented test command run, and does the live site hold up to wrong input?

- Found: `npm run replay` crashed on start. The eval harness had begun importing vitest (for PGlite cleanup), which plain `tsx` cannot load.
  Fixed: the cleanup is now registered by the eval file, and the replay is in CI with assertions, so it cannot break silently again.
- Tried: unknown family `/family/99`, unknown admin page, job endpoints with no secret (GET and POST), old `/decisions` link. All behaved as designed.
- Checked: the smoke test fails against a wrong site (2/32 against example.com), so it is not passing by accident.

## Tests are code too

Tests are reviewed with the change they guard. The rule in `AGENTS.md`: never weaken a test to turn it green.
New tests added for an incident are mutation-checked (break the code, confirm the test fails, restore).
