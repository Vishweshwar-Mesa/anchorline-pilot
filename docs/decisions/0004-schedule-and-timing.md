# ADR 0004: Schedule, timing and order types

Status: accepted.

- GitHub Actions cron (UTC), off the hour, with backup slots; every job idempotent (run_key in `job_runs`, unique `client_order_id`).
- decide 08:13 ET primary, 08:41 ET backup; scoring stops at 09:10 ET; entries are opening-auction market orders (`opg`) and are never sent after 09:27 ET (Alpaca rejects opg 09:28 to 19:00 ET). No intraday chasing.
- Exits due at the open: `opg` before 09:27 ET; market `day` while open; between the close and 19:00 ET no order type is accepted, so exits are deferred to the next decide.
- Close exits and the final flatten run at 15:04 ET with a 15:29 ET backup (not 02:15 IST = 15:45 ET as in the brief), because MOC (`cls`) is rejected after 15:50 ET and GitHub schedules can be late. After 15:49 ET a market `day` order is used while the market is open.
- Jobs are chunked: decide stores its phase in `state` and the workflow calls it until `done=true` (up to 12 calls).
- Hobby Vercel allows 300 s with Fluid compute, but each call is budgeted at 50 s (`JOB_BUDGET_MS`).
