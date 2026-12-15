# ADR 0008: Model choice and cost controls

- Triage: `claude-haiku-5-5` ($0.10 / $0.50 per million tokens under 100k-token prompts). Final thesis and email parsing: `claude-sonnet-5-5` ($2 / $10). Ids come from config/env (`TRIAGE_MODEL`, `THESIS_MODEL`, `EMAIL_MODEL`), never hard-coded in logic.
- Output via structured outputs (`output_config.format` json_schema) and re-validated with zod; effort `low`.
- No server-side refusal fallback: a refusal is treated as "not scored, not traded", which is the safe outcome.
- Every call logged to `llm_calls` (model, tokens, cost, prompt version). Spend is checked before each call: kill at USD 3/day stops all LLM calls (exits continue); alert at USD 5/day is shown on the dashboard and in the report. Daily item cap 400.


## Update 15 Dec 2026: cost ceiling (owner request)

Owner rule: burn as low as possible and never a model above Sonnet. Implemented: `ALLOWED_MODEL` (`/^claude-(haiku|sonnet)-/`) checked in config (`capModel`) and again in `AnthropicProvider` before any request; Haiku triage with thinking disabled; at most 12 Sonnet thesis calls per trading day, highest triage score first, the rest recorded as "not scored: daily thesis cap"; alert USD 1, kill USD 3 per day. Model ids and cost limits are operator fields (`OPERATOR_FIELDS`): always read from code/env, never from a stored config version or an email.

## Update 15 Dec 2026: Gemini as backup (owner request)

Anthropic stays primary. `FallbackProvider` sends a call to Google Gemini only when the Anthropic call itself failed (API error, rate limit, no credit, timeout, refusal); a bad or invalid answer is not retried, so cost never doubles. Haiku work maps to `GEMINI_FAST_MODEL` (default `gemini-3.5-flash-lite`), Sonnet work to `GEMINI_MODEL` (default `gemini-3.5-flash`); only Flash-class ids are accepted (`isAllowedGeminiModel`), Pro is never called. Gemini answers pass the same zod validation and count toward the same daily kill (priced at upper-end Flash list prices). Every backup call is logged in `llm_calls` with the Gemini model id and a `backup used` note.


## Update 15 Dec 2026, 20:40 IST: Gemini primary, Claude backup (owner decision)

The owner asked for Gemini as the primary model unless the case brief names Anthropic. The case PDF ("AI with Mihirr Sose, Term 2 End-term Build: Anchorline Capital") names no model or vendor; Anthropic appeared only in the build prompt. So the order is now Gemini first: the first pass runs on `gemini-3.5-flash-lite`, the full analysis and email parsing on `gemini-3.5-flash`; Claude (Haiku for the first pass, Sonnet for the rest) is called only when the Gemini call itself fails. Config keeps naming roles by their Claude ids, and `FallbackProvider` maps each role to each provider's model. Gemini Flash time limit 45 s (measured ~31 s), Flash-Lite 20 s; the cron handler starts chunks only in its first 150 s so a slow call plus its backup still ends inside 300 s. Same validation, same $1 alert / $3 kill. Revert without code: set `LLM_PRIMARY=anthropic` in Vercel.
