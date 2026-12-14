# ADR 0006: News sources chosen and trust priors

Status: accepted.

| Source | Status | Prior trust | Note |
|---|---|---|---|
| SEC EDGAR 8-K Atom feed | built | 0.80 | Official filings; material items only (1.01, 1.02, 2.01, 2.02, 2.05, 2.06, 3.01, 4.02, 5.02, 7.01, 8.01); EX-99.1 text fetched for up to 25 filings per run; CIK -> ticker via SEC company_tickers.json |
| Alpaca News (Benzinga) | built | 0.60 | Free-plan access not confirmed by docs; a 403 is recorded as feed error and reported |
| Finnhub general + merger news | built | 0.55 | Free tier, 60/min; company-news used for sector lookups only via profile2 |
| PR Newswire public RSS | built | 0.45 | Tickers only from "(NYSE: X)" style mentions |
| GlobeNewswire RSS | dropped | - | HTTP 403 to automated clients on 2026-12-15 |

Trust learning: trust = max(0.10, (prior x 6 + wins) / (6 + n)); win = trade beat SPY over the same holding window. Below 0.30 a source is ignored for entries. Same statistic per event type.
