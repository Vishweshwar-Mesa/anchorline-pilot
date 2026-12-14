# ADR 0008: Model choice and cost controls

- Triage: `claude-haiku-5-5` ($0.10 / $0.50 per million tokens under 100k-token prompts). Final thesis and email parsing: `claude-sonnet-5-5` ($2 / $10). Ids come from config/env (`TRIAGE_MODEL`, `THESIS_MODEL`, `EMAIL_MODEL`), never hard-coded in logic.
- Output via structured outputs (`output_config.format` json_schema) and re-validated with zod; effort `low`.
- No server-side refusal fallback: a refusal is treated as "not scored, not traded", which is the safe outcome.
- Every call logged to `llm_calls` (model, tokens, cost, prompt version). Spend is checked before each call: kill at USD 15/day stops all LLM calls (exits continue); alert at USD 5/day is shown on the dashboard and in the report. Daily item cap 400.
