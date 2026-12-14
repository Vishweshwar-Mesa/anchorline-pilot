# ADR 0001: External API verification (2026-12-15)

Status: accepted. Checked against live official docs on 2026-12-15 by a separate research pass. The live Alpaca trading host has been removed from this file on purpose (guardrail: it must appear nowhere in the repo).

Decisions taken from this check: OCO uses type=limit with take_profit.limit_price and stop_loss.stop_price, tif gtc, take-profit is the parent and stop is in legs; bars are paged with next_page_token; Alpaca News 403 is treated as 'feed unavailable' and reported; EDGAR CIK is zero-padded and must be normalised; Finnhub 'related' is a comma string; jobs stay under 60 s even though Hobby allows 300 s with Fluid compute; GitHub cron runs off the hour with backup slots.


## Alpaca: Trading API
1. **Base URL, endpoints, auth: CONFIRMED, with notes.**
   - Paper base is `https://paper-api.alpaca.markets` (live host intentionally not written here). Auth uses the headers `APCA-API-KEY-ID` and `APCA-API-SECRET-KEY`. HTTP Basic auth also works. OAuth client-credentials is "not yet available for Trading API". Sources: https://docs.alpaca.markets/docs/paper-trading, https://docs.alpaca.markets/us/docs/authentication
   - `GET /v2/orders` takes these parameters:
     - `status` = `open|closed|all`, default `open`.
     - `limit` defaults to **50**, max **500**.
     - `after` and `until` are **exclusive** timestamps, filtered on submission time.
     - `direction` defaults to `desc`.
     - `nested=true` rolls child orders up under `legs`.
     - Also available: `symbols`, `side`, and `after_order_id`/`before_order_id`. These cursors are mutually exclusive with each other. Search snippets also say they should not be combined with `after`/`until`.
     - Source: https://docs.alpaca.markets/us/reference/getallorders-1
   - `GET /v2/orders:by_client_order_id?client_order_id=` is confirmed. Source: https://docs.alpaca.markets/us/reference/getorderbyclientorderid
   - `DELETE /v2/orders/{order_id}` is confirmed. Source: https://docs.alpaca.markets/us/reference/deleteorderbyorderid-1
   - `GET /v2/clock` returns `timestamp`, `is_open`, `next_open`, `next_close`. Source: https://docs.alpaca.markets/us/reference/legacyclock
   - `GET /v2/calendar?start&end` takes an extra `date_type=TRADING|SETTLEMENT`. It returns `date`, `open`, `close` (HH:MM), `session_open`, `session_close` (HHMM), `settlement_date`. Source: https://docs.alpaca.markets/us/reference/legacycalendar
   - **DIFFERS:** the docs now label `/v2/clock` and `/v2/calendar` as **"Legacy"**. There is no deprecation notice, but a newer `GET /v3/calendar/{market}` exists (for example `XNYS`). It returns `core_start`/`core_end`, `pre_*`, `post_*`, and so on. A newer "Get Market Clock" page also exists (https://docs.alpaca.markets/us/reference/clock-1); I did not open it. Plan for a later migration. Source: https://docs.alpaca.markets/us/reference/calendar-2
   - `GET /v2/assets/{symbol_or_asset_id}` also accepts a CUSIP. Source: https://docs.alpaca.markets/us/reference/get-v2-assets-symbol_or_asset_id
     - Required fields: `id`, `class`, `exchange`, `symbol`, `name`, `status`, `tradable`, `marginable`, `shortable`, `fractionable`.
     - `class` is `us_equity` for stocks. `status` is `active|inactive`.
     - `exchange` is one of: `AMEX`, `ARCA`, `BATS`, `NYSE`, `NASDAQ`, `NYSEARCA`, `OTC`, `TXSE`, among others.
     - `attributes` is an **optional** array. Its values are `ptp_no_exception`, `ptp_with_exception`, `ipo`, `has_options`, `options_late_close`, `fractional_eh_enabled`, `overnight_tradable`, `overnight_halted`.

2. **`opg` / `cls` windows: CONFIRMED.**
   - `opg` orders submitted **after 9:28am and before 7:00pm ET are rejected**. Orders submitted after 7:00pm are queued for the next day's opening auction. Unfilled `opg` orders are canceled after the open. Works with market (MOO) or limit (LOO).
   - `cls` orders submitted **after 3:50pm and before 7:00pm ET are rejected**. Orders submitted after 7:00pm are queued for the next day's closing auction (MOC/LOC).
   - Fractional orders support only `day`. `opg` and `cls` are **not allowed for fractional**, so whole shares are fine.
   - Paper trading caveat: fills happen only when an order is marketable, 10% of fills are random partial fills, and there is no NBBO size check. The paper docs do not describe how auctions are simulated.
   - Sources: https://docs.alpaca.markets/docs/orders-at-alpaca, https://docs.alpaca.markets/reference/postorder

3. **OCO: CONFIRMED, with nuances.**
   - Use `order_class:"oco"` with `type` **must be `"limit"`**.
   - `take_profit.limit_price` is required. `stop_loss.stop_price` is required. `stop_loss.limit_price` is optional: leave it out for a stop leg, include it for a stop-limit leg.
   - Both legs share the same side.
   - "Currently only exit order is supported": OCO is designed for adding a TP and SL **to an existing position**.
   - The stop price must sit at least $0.01 below the TP limit price (for a sell).
   - **Not stated:** the allowed tif values for OCO. The examples use `gtc`, and bracket orders accept `day|gtc`. The docs also give no explicit rule that qty must match the position. Treat both as untested, and verify on paper.
   - **Legs differ from your assumption:** with `nested=true`, the **take-profit order is the parent** and the stop-loss is the child in `legs[]`. `group_role=take_profit` marks the top-level order, and all orders share a `group_id`.
   - `limit_price` and `stop_price` can be changed with replace.
   - Source: https://docs.alpaca.markets/docs/orders-at-alpaca

4. **`client_order_id` max length: 128 chars.** It is auto-generated if omitted. Source: https://docs.alpaca.markets/reference/postorder

## Alpaca: Market Data
5. **Base URL, snapshots, bars, plan limits: CONFIRMED, with notes.**
   - Base URL is `https://data.alpaca.markets`.
   - Snapshots: `GET /v2/stocks/snapshots?symbols=` returns `latestTrade.p`, `prevDailyBar.c`, `dailyBar{o,h,l,c,v,n,vw,t}`, `minuteBar`, `latestQuote`. `feed` defaults to `sip` with an unlimited subscription, otherwise `iex`. Source: https://docs.alpaca.markets/reference/stocksnapshots-1
   - Bars: `GET /v2/stocks/bars?symbols&timeframe=1Day&start&end&feed=iex&limit`. Source: https://docs.alpaca.markets/us/reference/stockbars
     - `limit` defaults to 1000, max 10000. **The limit counts total data points across all symbols**, not per symbol.
     - Results are sorted by symbol, then time, so you must page with `next_page_token`.
     - `adjustment` defaults to `raw`. Set `split` or `all` for adjusted history.
   - Basic (free) plan: real-time data is **IEX only**. 200 historical API calls per minute is **CONFIRMED**. Historical SIP data is only available up to 15 minutes ago.
   - SIP rule: "the `end` parameter must be at least 15 minutes old to query SIP data without a subscription". Otherwise you get "subscription does not permit querying recent SIP data" (403). **Always pass `feed=iex`** for intraday or current queries.
   - Sources: https://docs.alpaca.markets/docs/about-market-data-api, https://docs.alpaca.markets/us/docs/market-data-faq

6. **News API: params and fields CONFIRMED. Free-plan access NOT confirmed by docs.**
   - Endpoint: `GET https://data.alpaca.markets/v1beta1/news`.
   - Params: `symbols`, `start`, `end`, `limit` (1–**50**, default 10), `sort` (`asc|desc`, default `desc`, sorts by updated date), `include_content`, `exclude_contentless`, `page_token`.
   - Response: `{news:[...], next_page_token}`. Each item has `id` (int), `headline`, `author`, `created_at`, `updated_at`, `summary`, `content`, `images[{size,url}]`, `symbols[]`, `source`, and `url` (nullable).
   - **Differs:** without real-time entitlement, the `end` parameter defaults to 15 minutes before now. Expect news up to 15 minutes old on Basic.
   - The plan table does not mention News. A 403 is possible if your subscription doesn't cover it.
   - The source is Benzinga, per Alpaca's blog and search results. The reference page doesn't name it.
   - Sources: https://docs.alpaca.markets/us/reference/news-3, https://docs.alpaca.markets/us/docs/historical-news-data

## SEC EDGAR
7. **User-Agent, rate limit, Atom feed, ticker map: CONFIRMED.**
   - You must declare a User-Agent like `Sample Company Name AdminContact@<domain>.com`. The max rate is **10 requests/second**, and the SEC may throttle. Source: https://www.sec.gov/os/accessing-edgar-data
   - The `getcurrent` Atom feed works today: I fetched it live on 2026-12-15. Each entry looks like this:
     - `title` = `8-K - Fossil Group, Inc. (0000883569) (Filer)`. The CIK is zero-padded to 10 digits.
     - `link rel=alternate` points to the `...-index.htm` filing index.
     - `summary type="html"` contains `Filed: YYYY-MM-DD AccNo: ... Size: N KB`, then `<br>Item 5.04: ...<br>Item 9.01: ...`.
     - `updated` is ISO with an ET offset.
     - `category term="8-K"`.
     - `id` = `urn:tag:sec.gov,2008:accession-number=...`.
   - Feed caveats: the XML encoding is ISO-8859-1, and multiple entries can share an `id` (co-registrants). Dedupe on accession+CIK.
   - Ticker map at https://www.sec.gov/files/company_tickers.json is an object keyed by index: `{"0":{"cik_str":320193,"ticker":"AAPL","title":"Apple Inc."},...}`. `cik_str` is an **integer**, not zero-padded.

## Finnhub
8. **News endpoints, rate limits, fields: CONFIRMED.**
   - `/api/v1/news?category=general` is on the free tier, with no premium flag. Categories are `general|forex|crypto|merger`. `minId` is optional.
   - `/api/v1/company-news?symbol&from&to` is free with **1 year of history**. It covers **North American companies only**.
   - Rate limits: free plan is **60 calls/minute**, plus a **30 calls/second** cap. Over the limit you get HTTP 429. The free plan is for **personal use only**, per the pricing page.
   - Response fields: `category`, `datetime` (UNIX seconds), `headline`, `id` (int64), `image`, `related` (a comma-separated string, not an array), `source`, `summary`, `url`.
   - Sources: https://finnhub.io/docs/api/market-news, https://finnhub.io/docs/api/company-news, https://finnhub.io/docs/api/rate-limit (spec at https://finnhub.io/static/swagger.json), https://finnhub.io/pricing

## Anthropic
9. **Pricing and usage fields: CONFIRMED.** Model IDs are `claude-haiku-5-5` and `claude-sonnet-5-5`. Both are dateless pinned snapshots.
   - **Haiku 5.5 is priced by prompt length:**
     - Prompts up to 100k tokens: **$0.10 input / $0.50 output** per MTok.
     - Prompts over 100k tokens: **$0.50 / $2.50**. The prompt length counts cache reads and writes.
     - Cache read is $0.01.
   - **Sonnet 5.5: $2 input / $10 output** per MTok. Cache read is $0.10 (0.05x). A 5-minute cache write is $2.50.
   - Batch API is 50% off. Setting `inference_geo:"us"` adds a 1.1x multiplier.
   - Usage fields: `usage.input_tokens` and `usage.output_tokens` are confirmed. Also present: `cache_creation_input_tokens`, `cache_read_input_tokens`, `cache_creation{ephemeral_5m_input_tokens, ephemeral_1h_input_tokens}`, `output_tokens_details.thinking_tokens`, `server_tool_use`. **Total input = input_tokens + cache_creation_input_tokens + cache_read_input_tokens.**
   - Sources: https://platform.claude.com/docs/en/about-claude/pricing, https://platform.claude.com/docs/en/about-claude/models/overview, https://platform.claude.com/docs/en/api/messages

## GitHub Actions
10. **Schedule caveats: CONFIRMED.**
    - Scheduled runs "can be delayed during periods of high loads". If load is high enough, "some queued jobs may be dropped". The start of every hour is high-load, so schedule off the hour.
    - The minimum interval is 5 minutes. Schedules run only on the default branch.
    - **In a public repo, schedules are automatically disabled after 60 days of no repository activity.**
    - Schedules use UTC by default. **New:** an optional IANA `timezone` is now supported.
    - Source: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule

## Vercel
11. **Hobby duration and commercial use: DIFFERS from the older 10s/60s figures.**
    - With Fluid compute, which is **enabled by default**, Hobby functions default to and max out at **300s**.
    - The current docs no longer publish a separate non-Fluid Hobby limit. The older 10s default / 60s max is gone from the docs, so assume 300s with Fluid on.
    - Hobby is limited to **personal or non-commercial use** under ToS §4. The docs give no formal definition of "commercial". Anything revenue-generating or business-related needs Pro.
    - Hobby usage limits include 4 Active CPU-hours/month and 1M invocations. A Hobby team that goes over can be paused for up to 30 days.
    - Sources: https://vercel.com/docs/functions/limitations#max-duration, https://vercel.com/docs/functions/configuring-functions/duration, https://vercel.com/docs/plans/hobby, https://vercel.com/legal/terms
