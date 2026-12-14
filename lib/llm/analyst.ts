import { z } from "zod";
import { ANALYST_JSON_SCHEMA, ANALYST_PROMPT_VERSION, ANALYST_SYSTEM, EVENT_TYPES, analystUserPrompt } from "../../prompts/analyst.v1";
import { MeteredLlm } from "./client";

export const AnalysisSchema = z
  .object({
    ticker: z.string().max(10),
    event_type: z.enum(EVENT_TYPES),
    direction: z.enum(["bullish", "bearish", "neutral"]),
    materiality: z.number().min(0).max(1),
    confidence: z.number().min(0).max(1),
    expected_reaction: z.enum(["yes", "no"]),
    specific_event: z.boolean(),
    thesis: z.array(z.string().max(400)).min(1).max(5),
    risk_flags: z.array(z.string().max(100)).max(10),
    source_url: z.string().max(2000),
    unsure: z.boolean(),
    unsure_reason: z.string().max(500),
  })
  .strict();
export type Analysis = z.infer<typeof AnalysisSchema>;

export interface NewsForAnalysis {
  ticker: string | null;
  url: string;
  source: string;
  published_at: string;
  headline: string;
  text: string;
}

export async function analyze(llm: MeteredLlm, model: string, purpose: "triage" | "thesis", item: NewsForAnalysis) {
  return llm.json<Analysis>({
    model,
    system: ANALYST_SYSTEM,
    user: analystUserPrompt(item),
    jsonSchema: ANALYST_JSON_SCHEMA as any,
    validator: AnalysisSchema,
    purpose,
    promptVersion: ANALYST_PROMPT_VERSION,
    maxTokens: 1500,
  });
}
export { ANALYST_PROMPT_VERSION };
