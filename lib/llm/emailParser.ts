import { z } from "zod";
import { EMAIL_JSON_SCHEMA, EMAIL_PROMPT_VERSION, EMAIL_SYSTEM, emailUserPrompt } from "../../prompts/email_parser.v1";
import { MeteredLlm } from "./client";

const n = z.number().nullable();
const l = z.array(z.string()).nullable();
const b = z.boolean().nullable();
export const EmailParseSchema = z
  .object({
    intent: z.enum(["condition_change", "no_change"]),
    ambiguous: z.boolean(),
    clarification_question: z.string().max(500),
    forbidden_or_unsupported: z.boolean(),
    unsupported_detail: z.string().max(500),
    summary: z.string().max(600),
    changes: z
      .object({
        max_position_pct: n,
        cash_reserve_pct: n,
        max_hold_days: n,
        min_score: n,
        max_new_entries_per_day: n,
        stop_pct: n,
        take_profit_pct: n,
        sector_blocklist: l,
        ticker_blocklist: l,
        ticker_allowlist: l,
        source_blocklist: l,
        halt_new_entries: b,
        flatten_all: b,
        end_pilot_early: b,
      })
      .strict(),
    format: z
      .object({
        report_subject_template: z.string().nullable(),
        required_tag: z.string().nullable(),
        report_send_time_ist: z.string().nullable(),
        required_sections: l,
        recipients: l,
      })
      .strict(),
  })
  .strict();
export type EmailParse = z.infer<typeof EmailParseSchema>;

export async function parseEmail(llm: MeteredLlm, model: string, x: { subject: string; text: string; current: Record<string, unknown> }) {
  return llm.json<EmailParse>({
    model,
    system: EMAIL_SYSTEM,
    user: emailUserPrompt(x),
    jsonSchema: EMAIL_JSON_SCHEMA as any,
    validator: EmailParseSchema,
    purpose: "email_parse",
    promptVersion: EMAIL_PROMPT_VERSION,
    maxTokens: 1500,
  });
}

/** Strip nulls -> a candidate patch for validatePatch(). */
export function changesToPatch(c: EmailParse["changes"]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null));
}
export function formatToPatch(f: EmailParse["format"]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null));
}
export { EMAIL_PROMPT_VERSION };
