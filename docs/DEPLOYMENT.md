# Deployment

Hosting: Vercel (Hobby), production URL https://anchorline-pilot-liard.vercel.app. Database: Neon Postgres (free). Scheduler: GitHub Actions. CI: `.github/workflows/ci.yml`.

## First deploy

1. **Database.** Create a Neon project (region US East, close to Alpaca and Vercel iad1). Copy the *pooled* connection string into `.env` as `DATABASE_URL`, then:
   ```bash
   npm run db:migrate          # applies db/migrations/*.sql, safe to re-run
   ```
2. **Vercel project.**
   ```bash
   vercel link                 # project name: anchorline-pilot
   # load every non-empty key from .env into Production (values never printed):
   for k in $(grep -E '^[A-Z_]+=.+' .env | cut -d= -f1); do grep "^$k=" .env | cut -d= -f2- | tr -d '\n' | vercel env add "$k" production; done
   vercel deploy --prod
   ```
   Check that Deployment Protection is **off** for production (Settings > Deployment Protection), so the dashboard opens with no login.
3. **GitHub secrets** (repo Settings > Secrets > Actions, or `gh secret set`):
   - `CRON_SECRET`: same value as in Vercel.
   - `JOB_BASE_URL`: the production URL, e.g. `https://anchorline-pilot.vercel.app`.
   - `ANTHROPIC_API_KEY` (optional): enables the maker-checker eval in CI.
   - `VERCEL_TOKEN` (optional): enables the gated deploy job in CI.
4. **Dry run.** Keep `DRY_RUN=true`. Trigger jobs by hand: Actions > jobs > Run workflow > `mail-poll`, then `decide`. Check `/api/health` (200) and `/owner`.
5. **Go live.** Inside the pilot window set `DRY_RUN=false` in Vercel and redeploy:
   ```bash
   vercel env rm DRY_RUN production -y && printf false | vercel env add DRY_RUN production && vercel deploy --prod
   ```

## Deploy gate

CI must be green before any production deploy: `npm run lint` (typecheck, live-host grep, secret grep), `npm test`, `npm run evals` (62 cases on the memory store and on PGlite Postgres), `npm run build`. Any critical eval failure blocks the deploy.

## Rollback

- Code: `vercel rollback` (or promote the previous deployment in the Vercel dashboard), then revert the commit and push.
- Behaviour, without a deploy: set `DRY_RUN=true` in Vercel (no orders at all), or send a verified email with `halt` (no new entries; exits still run).
- Database: Neon point-in-time restore (free tier keeps a short history) or restore from `pg_dump`.

## Smoke test (one time)

During US market hours (19:00 to 01:30 IST in December), with a 1-share order on a liquid stock, then **reset the paper account** in the Alpaca dashboard so the assessors read a clean record. Because the pilot window is already open, a reset also removes pilot trades: run the smoke test before the first live decide, or skip it.
