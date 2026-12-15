# Dashboard design

Updated with every UI change, like the changelog.

## 1. Direction

Redesign 15 Dec 2026 (owner asked for cost analysis, graphs and visual data, and left the choice to us). A mix of references: a bento card grid in the spirit of 21st.dev dashboard blocks, chart styling in the spirit of shadcn/ui charts (thin lines, recessive grid, crosshair tooltip), bullet and dumbbell forms from classic dashboard practice. All charts are our own SVG in `app/components/charts.tsx` and `app/components/spark.tsx`, with no chart library.
Anchorline Capital publishes no brand, so there is no logo and no brand colour; we never copy another brand.
Feel: a private-bank statement, not a trading app. Quiet, data-dense, accurate. No hype, emoji, confetti, neon, flashing tickers or gradients behind data.

## 2. Tokens

All colours are CSS variables in `app/globals.css`. Both themes ship: `prefers-color-scheme` picks the default and a visible toggle (sidebar footer) overrides it, remembered in `localStorage` inside try/catch. An inline head script applies the saved theme before paint, so there is no flash.

| Token | Light | Dark |
|---|---|---|
| background | #FFFFFF | #0B1220 |
| surface | #F8FAFC | #111A2E |
| border | #E5E7EB | #1F2A44 |
| text | #111827 | #E5E7EB |
| muted | #64748B | #94A3B8 |
| accent | #1D4ED8 | #60A5FA |
| gain | #15803D | #4ADE80 |
| loss | #B91C1C | #F87171 |
| warning | #B45309 | #FBBF24 |

### Contrast (WCAG 2.x formula, computed with a node script on 2026-12-15)

| Theme | Foreground | on background | on surface |
|---|---|---|---|
| light | text #111827 | 17.74 | 16.96 |
| light | muted #64748B | 4.76 | 4.55 |
| light | accent #1D4ED8 | 6.70 | 6.41 |
| light | gain #15803D | 5.02 | 4.79 |
| light | loss #B91C1C | 6.47 | 6.18 |
| light | warning #B45309 | 5.02 | 4.80 |
| dark | text #E5E7EB | 15.12 | 14.01 |
| dark | muted #94A3B8 | 7.30 | 6.76 |
| dark | accent #60A5FA | 7.36 | 6.82 |
| dark | gain #4ADE80 | 10.74 | 9.95 |
| dark | loss #F87171 | 6.77 | 6.27 |
| dark | warning #FBBF24 | 11.22 | 10.39 |

Every pair is at least 4.5:1, so no token was changed. The closest is light muted on surface (4.55).

### Type

One sans family: the system UI stack (no web-font download, so nothing shifts as it loads). Mono (`ui-monospace`) is used only for tickers and order ids. Scale 12 / 14 / 16 / 20 / 28 (`--fs-*`). Each page has one H1. Every figure uses `font-variant-numeric: tabular-nums`.

### Numbers

- Money is USD with two decimals and thousands separators (`$100,000.00`).
- Returns are signed percentages (`+1.23%`).
- A gain or loss is never shown by colour alone: it always carries a sign and an arrow (up, down, or a diamond for unchanged), plus screen-reader text.
- An unknown value is a dash with a reason (tooltip or note). No number is shown unless it is in the database.

## 3. Layout and components

- App shell (16 Dec): a slim top bar with the brand "Anchorline Capital Pilot" only, and a fixed left sidebar (`app/components/Shell.tsx`, client, `usePathname`) with grouped navigation and `aria-current` on the active page. Sidebar footer: "last updated <time IST>" (from `loadShell()` in the root layout) and the theme toggle. Under 1024px the sidebar is a slide-in drawer opened by a button in the top bar (Escape or the scrim closes it). The paper-money badge was removed from the website at the owner's request (16 Dec); emails are unchanged.
- Content sits on a 12-column grid with a max width of 1200px. It is mobile first: tiles stack at 390px.
- Tables scroll horizontally inside their card (`.table-wrap`) and never break the page.

| Component | File | Notes |
|---|---|---|
| Shell | app/components/Shell.tsx | top bar (brand), sidebar groups Views / Admin / Guide, drawer under 1024px |
| PageHead, Progress, loadFailed | app/components/ui.tsx | page title block; "Completed trades X / 20" with days left; throw-on-failure helper (see States) |
| RoiModule | app/components/RoiModule.tsx | editable ROI inputs with defaults, every formula shown |
| ThemeToggle | app/components/ThemeToggle.tsx | `aria-label`, remembers the choice |
| Card | app/components/ui.tsx | states: content, empty, error, stale chip |
| Kpi | app/components/ui.tsx | label, value, note |
| TableWrap | app/components/ui.tsx | semantic table with caption, scroll region with a label |
| Expand | app/components/ui.tsx | `<details>/<summary>` row expand: keyboard accessible, no JS |
| LineChart | app/components/LineChart.tsx | hand-rolled SVG; portfolio solid, SPY dashed; axes labelled with units; `<title>` tooltips; "No data yet" under 2 points; the caller adds a table alternative |
| Delta, formatters | app/components/format.tsx | sign + arrow + colour |
| Burn meter | app/karthik/page.tsx (Costs) | `role="meter"` with alert and kill marks |
| Job strip | app/karthik/page.tsx (Health) | last run and status of each job |

## 4. Screens mapped to the components map

| Screen | Route | Built | What it shows |
|---|---|---|---|
| Karthik | /karthik | built | KPI row; halt/flatten banner; equity curve vs SPY with a table; positions; trade ledger (expandable reason, news link, source, score, trust used, gate checks, order ids, fills, P&L); rejected candidates; source trust and trust changes; loop health; cost table and burn meter; conditions history; email log (verified outcomes including NOT applied, "Other emails (ignored)", sent emails with validator result); job health strip; reconciler status |
| Cost and burn panel | /karthik#cost | built | LLM spend per day and model (calls, tokens, cost); data and hosting at $0.00; meter against the alert ($5) and kill ($15) thresholds |
| Family 07 | /family/07 | built | "Your family's share" value, change, cash, pro-rata holdings, "What we did this week" in sentences. No costs, scores or internals. Other ids return the not-found page |
| Owner | /owner | built | one screen on desktop: value, return, SPY, vs SPY, win rate, n of 20, equity curve with table, one status paragraph written from stored numbers only |
| Demo | /demo | built | one-minute recording script and how to send a test condition email |
| Health | /api/health | built | JSON job freshness (503 when the database is unreachable, a job failed and has not recovered, or there was no decide run in 36 h) |
| Landing | / | built | links to the three views and the demo |

**There is no human approve/edit/reject screen.** The brief requires the system to run fully on its own while nobody at Anchorline is awake, so this is a recorded decision (docs/decisions/0003-no-approval-screen.md). Instead, /karthik shows the risk-gate result for every trade and candidate, plus the active kill switches and halts.

## 5. States (every screen)

| State | What the user sees |
|---|---|
| Loading | `app/karthik/loading.tsx`, `app/owner/loading.tsx`: "Loading figures from the pilot database..." (`role=status`) |
| Empty | Designed text per card, for example "No trades yet. The first run is at 18:45 IST.", "No email from Karthik yet.", "No data yet. A chart needs at least two recorded points." |
| Error | A failed database read throws at run time, so incremental regeneration keeps serving the last good page; a page that never rendered shows `app/error.tsx` ("Figures could not be loaded", `role=alert`, Try again). During `next build` the error state is rendered instead (`loadFailed` in ui.tsx) and replaced on the next 30 s revalidation |
| Stale | Warning chip "Stale: data is N hours old" when the latest snapshot is older than 36 h; job tiles marked stale or failed |
| AI-unsure | A candidate the model was unsure about shows the chip "unsure, not acted on" with its reason. An email parse it was unsure about shows "unsure, NOT applied" with the clarifying question |

## 6. Trust elements

- Every trade links to its source news item (new tab) and shows the source name and publication time.
- Score reasoning: the full written reason contains the score formula with each input. The gate's checks are expandable, each marked PASS or FAIL with its detail.
- Job status strip and /api/health.
- Email outcomes are quoted from the stored outcome: "applied", "NOT applied" or "unsure, NOT applied". Ignored senders are listed separately.
- There is no undo (orders are final). Halt and flatten status is always visible in the banner at the top of /karthik.

## 7. Accessibility

- Keyboard navigable, with a skip link and visible focus rings (`:focus-visible` uses the accent).
- Tables are semantic, with captions and headers.
- The theme toggle has an `aria-label`. Each scroll region is focusable and labelled.
- `prefers-reduced-motion` is respected (there are no animations anyway).
- No layout shift: system fonts, a fixed-width toggle, and SVG charts sized by viewBox.
- Works with no login and no cookies. Only `localStorage` is used, for the theme, and its absence is handled.

## 8. Functional design

Main flow:
1. News arrives (SEC EDGAR 8-K, Alpaca News, Finnhub, PR Newswire).
2. A code prefilter runs, then an LLM scores each item (JSON only, no tools).
3. A deterministic score is computed and the risk gate is applied.
4. A market-on-open order is placed in the paper account.
5. The fill is recorded and protective OCO orders are placed.
6. The evening report is emailed.
7. When a trade closes, it is compared with SPY and the source trust is updated.

Each step appears on /karthik (ledger, rejected candidates, trust, health).

Controls:
- **Theme toggle** switches light and dark and remembers the choice.
- **Row expand** (`details`) shows the full reason, gate checks or chart tables.
- **Tab switch** links between the three views.
- There are no inputs and no actions that change data: the dashboard is read-only.

Validated:
- Server-side reads only, with the service role.
- The family id must be "07".
- Unknown values render as "-".

Failures:
- A failed model call shows the candidate as "error" with the recorded reason, for example "model output rejected (...): not traded".
- An empty or unreadable feed shows on the source-trust table as `empty`, `error` or `skipped`, with the note, and in the evening report.
- A database failure shows the error state, never zeros.

## 9. Screenshots

The six checks (3 views x 2 themes), each at 390px and 1280px:

| View | Light | Dark |
|---|---|---|
| /karthik | pending: taken after deploy | pending: taken after deploy |
| /family/07 | pending: taken after deploy | pending: taken after deploy |
| /owner | pending: taken after deploy | pending: taken after deploy |


## Charts (added 15 Dec 2026)

Chart colours are separate tokens from the UI accent, validated with the dataviz palette validator (CVD separation, lightness band, contrast):

| Slot | Use | Light (on #f8fafc) | Dark (on #111a2e) |
|---|---|---|---|
| `--s1` | Portfolio, Haiku | #257de0 | #338ced |
| `--s2` | SPY, Sonnet | #f47230 | #e76624 |
| `--s3` | Cash, Gemini | #00b894 | #00a888 |
| status good / warning / critical | job grid, bullet | #0aac23 / #fbb315 / #dc3c3d | same |

The light slots pass with a contrast WARN, so every chart has visible labels and a table view (an expander under each chart). Status colours always come with an icon and a word (✓ ok, ✕ fail).

| Page | Visuals |
|---|---|
| `/karthik` | KPI tiles with sparklines; portfolio vs SPY line (SPY dashed); pipeline funnel; rejection reasons bars; trade cards (score bar against the minimum, rules passed, reason in an expander, full ledger in an expander); holdings with cash vs invested and position size against the cap; source trust dumbbell (start to now, 0.30 floor); cost: bullet against alert and kill, totals per call and per trade, stacked daily spend by model family; job health grid for the last 7 days |
| `/owner` (Mr Anand) | 4 big numbers, portfolio vs SPY line, cash vs invested bar, one plain paragraph |
| `/family/07` | share value over time, cash vs in companies, holdings bars, plain sentences |

Every chart has an empty state that says when data will arrive (first decision 18:43 IST, first equity snapshot after the US open).

## Home page and motion (added 15 Dec 2026)

Home (`app/page.tsx`): live hero numbers, animated pipeline (`app/components/Pipeline.tsx`, boxes match the code stages; AI step in slot 2 colour, human step dashed), view cards, today's IST schedule, guardrails. Motion (`app/components/Motion.tsx`, GSAP 3.15 with `useGSAP` and ScrollTrigger): rise-in for cards, count-up for KPI numbers (ends on the exact server text), line draw, bar and meter growth, once per element on scroll. `gsap.matchMedia("(prefers-reduced-motion: no-preference)")` gates all of it. Polish tokens: `--radius` 12px, `--shadow`, `--ring`.


## Pages and shell (16 Dec 2026)

Sidebar: **Views** Overview `/`, Mr Anand `/owner`, Karthik `/karthik`, Committee `/committee` (`/decisions` redirects), Families `/families` with Family 01 to 14 `/family/01`..`/family/14` (listed under Families when a family page is open). **Admin** Orders `/admin/orders`, Job runs `/admin/runs`, Cost and ROI `/admin/roi`, Logs `/admin/logs`, Sources and learning `/admin/sources`. **Guide** Demo `/demo`.

| Page | Sections |
|---|---|
| Overview | hero numbers, progress to 20, pipeline counts, four view cards, IST schedule (Vercel Cron), guardrails |
| Mr Anand | value, gain or loss, vs SPY, progress; plain paragraph and cash vs stocks; cost versus result; rules kept (cap, cash floor, max hold, safety stops); his "all into the hottest stock" idea versus the largest position now; latest decisions in one line each; value line |
| Karthik | halt banner, KPIs, portfolio vs SPY, funnel, trade cards and full ledger, rejection reasons, results by source (trades, win rate, avg return, trust; how to block a source by email), trust, daily cost, holdings, conditions, email log, system health; links to the admin pages. Lower cards sit in two independent columns so no card leaves a hole |
| Committee | progress, rules in force, six trade-offs, one decision record per trade (news, what the AI said, score vs bar with the formula, every rule check, size and band, exit plan, outcome), the 15 best rejected ideas per day, conditions changed (email or owner decision), Karthik's emails and what was done |
| Families / Family NN | index of 14 families (value, share, gain, representative) and the 14 to 50 scaling note; each family page shows only its share: value, change, cash, value line, holdings scaled to the share, what we did and why with the news link. Families come from `lib/dashboard/families.ts` (no personal names) |
| Orders | counts per status, the 15 Dec expired-at-open incident, every order (side, purpose, qty, type/TIF, sent IST and ET, estimated value, status, fill, ids, score, related log events), per-order timeline and a diagnosis panel for every order that did not fill |
| Job runs | plain feedback list, expected schedule (IST, ET, what each job does), a grid of each job on each pilot day (ran, MISSED, pending, not run before go-live), full history |
| Cost and ROI | spend, burn rate, projections; ROI model (editable inputs, assumptions labelled, formulas shown); the pilot's real numbers and cost per unit; where the saved time can go; spend per day by model, cumulative spend, headroom against $1/$3, spend by purpose |
| Logs | events table filtered by level and job through links (`?level=warn&job=decide`), newest 300. Public: addresses masked, other people's subjects hidden, no raw jsonb, secrets scrubbed |
| Sources and learning | trust start to now, how learning works, each feed's last fetch and today's yield, trust by event type, every trust change |

Fixes in the same change: the equity line no longer draws backwards (baseline plotted at the prior close and points sorted); holdings are empty when the latest snapshot has no positions; unknown P&L stays "-" instead of $0.00; flat lines get axis room so tick labels never repeat.
