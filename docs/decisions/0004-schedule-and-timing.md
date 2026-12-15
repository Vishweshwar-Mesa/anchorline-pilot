# ADR 0004: Schedule, timing and order types

Status: accepted.

- GitHub Actions cron (UTC), off the hour, with backup slots; every job idempotent (run_key in `job_runs`, unique `client_order_id`).
- decide 08:13 ET primary, 08:41 ET backup; scoring stops at 09:10 ET; entries are opening-auction market orders (`opg`) and are never sent after 09:27 ET (Alpaca rejects opg 09:28 to 19:00 ET). No intraday chasing.
- Exits due at the open: `opg` before 09:27 ET; market `day` while open; between the close and 19:00 ET no order type is accepted, so exits are deferred to the next decide.
- Close exits and the final flatten run at 15:04 ET with a 15:29 ET backup (not 02:15 IST = 15:45 ET as in the brief), because MOC (`cls`) is rejected after 15:50 ET and GitHub schedules can be late. After 15:49 ET a market `day` order is used while the market is open.
- Jobs are chunked: decide stores its phase in `state` and the workflow calls it until `done=true` (up to 12 calls).
- Hobby Vercel allows 300 s with Fluid compute, but each call is budgeted at 50 s (`JOB_BUDGET_MS`).

## Update 15 Dec 2026: second scheduler

GitHub had not fired any scheduled run in the first ~16 hours after the repo was created (manual `workflow_dispatch` works). Backup: Vercel Cron (`vercel.json`), Hobby plan = once a day per job, fires anywhere in its UTC hour: mail-poll 12h, decide 13h (08:00-08:59 ET), report 14h, after-open 15h, final-flatten 20h (15:00-15:59 ET; after 15:49 ET the code uses a market day order instead of MOC), settle 22h. Vercel calls `GET /api/jobs/<name>` with the `CRON_SECRET` bearer; the GET handler loops the job's chunks for up to 240 s (maxDuration 300). Jobs are idempotent, so whichever scheduler fires second is skipped by its run key. The Actions log prints only job/status/done/phase (public repo: summaries can hold email subjects).
