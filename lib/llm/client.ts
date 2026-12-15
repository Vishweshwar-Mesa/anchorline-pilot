import { isAllowedModel } from "../config";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { Store } from "../store/types";

/** USD per million tokens (prompts under 100k tokens). Source: platform.claude.com pricing, checked 2026-12-15 (ADR 0001). */
export const PRICING: Record<string, { in: number; out: number }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-opus-5-5": { in: 4, out: 20 },
};
export function costUsd(model: string, inTok: number, outTok: number): number {
  const p = PRICING[model] ?? { in: 4, out: 20 }; // unknown model: assume the expensive price so the kill switch errs safe
  return (inTok * p.in + outTok * p.out) / 1_000_000;
}

export interface JsonCall<T> {
  model: string;
  system: string;
  user: string;
  jsonSchema: Record<string, unknown>;
  validator: z.ZodType<T>;
  purpose: "triage" | "thesis" | "email_parse" | "checker";
  promptVersion: string;
  maxTokens?: number;
}
export type JsonResult<T> = { ok: true; data: T; inTok: number; outTok: number } | { ok: false; error: string; inTok: number; outTok: number };

/** The LLM boundary. No tools are ever passed. Output must validate or it is rejected. */
export interface LlmProvider {
  json<T>(c: JsonCall<T>): Promise<JsonResult<T>>;
}

export class AnthropicProvider implements LlmProvider {
  private client: Anthropic;
  constructor(apiKey?: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 40_000 });
  }
  async json<T>(c: JsonCall<T>): Promise<JsonResult<T>> {
    let inTok = 0;
    let outTok = 0;
    if (!isAllowedModel(c.model)) return { ok: false, error: `model not allowed: only Haiku or Sonnet (got ${c.model})`, inTok, outTok };
    try {
      const res: any = await (this.client.messages.create as any)({
        model: c.model,
        max_tokens: c.maxTokens ?? 2000,
        system: c.system,
        messages: [{ role: "user", content: c.user }],
        // Haiku does the high-volume first pass with thinking off (cheapest); Sonnet keeps adaptive thinking at low effort.
        ...(/haiku/.test(c.model) ? { thinking: { type: "disabled" } } : {}),
        output_config: { effort: "low", format: { type: "json_schema", schema: c.jsonSchema } },
      });
      inTok = (res.usage?.input_tokens ?? 0) + (res.usage?.cache_creation_input_tokens ?? 0) + (res.usage?.cache_read_input_tokens ?? 0);
      outTok = res.usage?.output_tokens ?? 0;
      if (res.stop_reason === "refusal") return { ok: false, error: "model refused", inTok, outTok };
      if (res.stop_reason === "max_tokens") return { ok: false, error: "output truncated", inTok, outTok };
      const text = (res.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
      return validateJson(text, c.validator, inTok, outTok);
    } catch (e: any) {
      return { ok: false, error: `api error: ${String(e?.message ?? e).slice(0, 200)}`, inTok, outTok };
    }
  }
}

export function validateJson<T>(text: string, v: z.ZodType<T>, inTok: number, outTok: number): JsonResult<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "not valid JSON", inTok, outTok };
  }
  const r = v.safeParse(parsed);
  if (!r.success) return { ok: false, error: `schema: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, inTok, outTok };
  return { ok: true, data: r.data, inTok, outTok };
}

/** Mock for tests/evals: a function returns the raw text the "model" would produce. */
export class MockProvider implements LlmProvider {
  calls: JsonCall<any>[] = [];
  constructor(private respond: (c: JsonCall<any>) => string) {}
  async json<T>(c: JsonCall<T>): Promise<JsonResult<T>> {
    this.calls.push(c);
    return validateJson(this.respond(c), c.validator, 1000, 200);
  }
}

/** Wraps a provider: checks the spend kill switch BEFORE each call and logs every call to llm_calls. */
export class MeteredLlm {
  constructor(private p: LlmProvider, private store: Store, private ctx: { job: string; costDate: string; killUsd: number }) {}

  async spendToday(): Promise<number> {
    const rows = await this.store.select("llm_calls", { eq: { cost_date: this.ctx.costDate } });
    return rows.reduce((a, r) => a + Number(r.cost_usd || 0), 0);
  }
  async json<T>(c: JsonCall<T>): Promise<JsonResult<T> | { ok: false; error: "llm_killed"; inTok: 0; outTok: 0 }> {
    const spent = await this.spendToday();
    if (spent >= this.ctx.killUsd) return { ok: false, error: "llm_killed", inTok: 0, outTok: 0 };
    const r = await this.p.json(c);
    await this.store.insert("llm_calls", {
      cost_date: this.ctx.costDate,
      job: this.ctx.job,
      purpose: c.purpose,
      model: c.model,
      prompt_version: c.promptVersion,
      input_tokens: r.inTok,
      output_tokens: r.outTok,
      cost_usd: Number(costUsd(c.model, r.inTok, r.outTok).toFixed(6)),
      ok: r.ok,
      error: r.ok ? null : r.error,
    });
    return r;
  }
}
