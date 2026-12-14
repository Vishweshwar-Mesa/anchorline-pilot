# Runbook

## Debug order
1. **Recent changes:** `CHANGELOG.md`, `git log`, latest `config_versions` and `format_contracts` rows (did an email change something?).
2. **AI layer:** `llm_calls` (errors, spend vs kill), candidates with status `error`/`unsure` and their `reject_reason`.
3. **Database:** Neon console (compute suspended? it wakes on the next query; check the connection string and usage limits), `job_runs` failures, `events` with level error/halt.
4. **Hosting:** Vercel deployment and function logs; `/api/health`.
5. **External APIs:** Alpaca (account, orders), `sources.last_fetch_status`, Gmail (app password valid, IMAP on), GitHub Actions run history for `jobs`.

## Common actions
- **Run a job now:** GitHub > Actions > jobs > Run workflow > pick the job. Safe to repeat (idempotent).
- **Halt new entries:** email from Karthik "Halt new entries", or set `halt_new_entries` via a new `config_versions` row (version = max + 1, source `system`).
- **Flatten everything:** email "Flatten all positions" (applies at the next allowed order time), or close positions in the Alpaca paper dashboard and record it in CHANGELOG.
- **Paper-URL refusal:** jobs return "REFUSING TO RUN". Fix `ALPACA_BASE_URL` in Vercel env to the paper URL. Never use live keys.
- **Report not sent:** `outbound_emails` row shows `blocked` (validator errors) or `failed` (SMTP). Fix, then re-run the `report` job (it resends only if not already sent).
- **Feed errors:** `sources.last_fetch_note`. A 403 on Alpaca News means the data plan does not include news; the system continues with other sources and reports it.
- **Revert:** `git revert <commit>` and push; Vercel redeploys. Config changes are reverted by inserting a new config version with the old values.

## Pilot end (after 18 Dec close)
- Confirm `trades` has no `open`/`exit_submitted` rows and Alpaca has no positions.
- Export tables (`pg_dump $DATABASE_URL` or Neon console) for the assessment.
- DPDP cleanup when the assessment is over: `delete from emails; delete from outbound_emails;`.
