import { isAllowedModel, isAllowedGeminiModel } from "../config";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { Store } from "../store/types";

/** USD per million tokens (prompts under 100k tokens). Source: platform.claude.com pricing, checked 2026-12-15 (ADR 0001). */
export const PRICING: Record<string, { in: number; out: number }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  // Gemini backup (Flash class only). Upper-end list prices so the kill switch errs safe; free-tier keys cost nothing.
  "gemini-flash-lite": { in: 0.1, out: 0.4 },
  "gemini-flash": { in: 0.5, out: 3 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-opus-5-5": { in: 4, out: 20 },
};
export function costUsd(model: string, inTok: number, outTok: number): number {
  const family = /^gemini-.*flash-lite/.test(model) ? "gemini-flash-lite" : /^gemini-.*flash/.test(model) ? "gemini-flash" : model;
  const p = PRICING[model] ?? PRICING[family] ?? { in: 4, out: 20 }; // unknown model: assume the expensive price so the kill switch errs safe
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
/** `model` is set when a different model than requested answered (backup provider); `note` is logged with the call. */
type ResultMeta = { inTok: number; outTok: number; model?: string; note?: string };
export type JsonResult<T> = ({ ok: true; data: T } & ResultMeta) | ({ ok: false; error: string } & ResultMeta);

/** The LLM boundary. No tools are ever passed. Output must validate or it is rejected. */
export interface LlmProvider {
  json<T>(c: JsonCall<T>): Promise<JsonResult<T>>;
}

export class AnthropicProvider implements LlmProvider {
  private client: Anthropic;
  constructor(apiKey?: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 1, timeout: 25_000 }) // worst case ~50 s, then the backup: keeps a job chunk inside the 300 s function limit;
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
      model: r.model ?? c.model,
      prompt_version: c.promptVersion,
      input_tokens: r.inTok,
      output_tokens: r.outTok,
      cost_usd: Number(costUsd(r.model ?? c.model, r.inTok, r.outTok).toFixed(6)),
      ok: r.ok,
      error: [r.note, r.ok ? null : r.error].filter(Boolean).join(" | ") || null,
    });
    return r;
  }
}

/**
 * Gemini backup (Google AI, generateContent REST). Same contract as AnthropicProvider: no tools, JSON only,
 * output re-validated with zod. Flash-class models only (owner rule: nothing above Sonnet).
 */
export class GeminiProvider implements LlmProvider {
  constructor(private apiKey: string, private fetchImpl: typeof fetch = fetch) {}
  async json<T>(c: JsonCall<T>): Promise<JsonResult<T>> {
    let inTok = 0;
    let outTok = 0;
    if (!isAllowedGeminiModel(c.model)) return { ok: false, error: `model not allowed: Gemini Flash only (got ${c.model})`, inTok, outTok, model: c.model };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:generateContent`;
    const body = (schemaKey: "responseJsonSchema" | null) => ({
      systemInstruction: { parts: [{ text: c.system }] },
      contents: [{ role: "user", parts: [{ text: c.user }] }],
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: c.maxTokens ?? 2000, thinkingConfig: { thinkingLevel: "low" }, ...(schemaKey ? { [schemaKey]: c.jsonSchema } : {}) },
    });
    try {
      const ctl = AbortSignal.timeout(/lite/.test(c.model) ? 20_000 : 45_000); // Flash full analysis measured ~31 s on 15 Dec
      const post = (b: object) => this.fetchImpl(url, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey }, body: JSON.stringify(b), signal: ctl });
      let res = await post(body("responseJsonSchema"));
      if (res.status === 400) res = await post(body(null)); // older API surface without JSON Schema: zod still validates
      const j: any = await res.json().catch(() => ({}));
      inTok = j?.usageMetadata?.promptTokenCount ?? 0;
      outTok = (j?.usageMetadata?.candidatesTokenCount ?? 0) + (j?.usageMetadata?.thoughtsTokenCount ?? 0);
      if (!res.ok) return { ok: false, error: `api error: gemini HTTP ${res.status} ${String(j?.error?.status ?? "")}`.trim(), inTok, outTok, model: c.model };
      const cand = j?.candidates?.[0];
      if (cand?.finishReason === "MAX_TOKENS") return { ok: false, error: "output truncated", inTok, outTok, model: c.model };
      if (cand?.finishReason && !["STOP", "FINISH_REASON_UNSPECIFIED"].includes(cand.finishReason)) return { ok: false, error: `model refused (${cand.finishReason})`, inTok, outTok, model: c.model };
      const text = (cand?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("");
      return { ...validateJson(text, c.validator, inTok, outTok), model: c.model };
    } catch (e: any) {
      return { ok: false, error: `api error: gemini ${String(e?.name === "TimeoutError" ? "timeout" : e?.message ?? e).slice(0, 120)}`, inTok, outTok, model: c.model };
    }
  }
}

/**
 * Primary first; the backup is used only when the primary call itself failed (API error, rate limit, no credit,
 * timeout, refusal). A schema or JSON failure is NOT retried on the backup, so cost never doubles on bad output.
 * Config names a role by its Claude id (triage = Haiku, thesis and email = Sonnet); the map functions turn the role
 * into each provider's model, so the same config works whichever provider is primary.
 */
export class FallbackProvider implements LlmProvider {
  constructor(private primary: LlmProvider, private backup: LlmProvider, private mapBackup: (roleModel: string) => string, private mapPrimary: (roleModel: string) => string = (m) => m) {}
  async json<T>(c: JsonCall<T>): Promise<JsonResult<T>> {
    const pm = this.mapPrimary(c.model);
    const r = await this.primary.json({ ...c, model: pm });
    if (r.ok || !/^(api error|model refused)/.test(r.error)) return { ...r, model: r.model ?? pm };
    const model = this.mapBackup(c.model);
    const b = await this.backup.json({ ...c, model });
    return { ...b, model, note: `backup used: ${pm} failed (${r.error.slice(0, 80)})` };
  }
}
