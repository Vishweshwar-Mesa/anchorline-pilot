import { simpleParser } from "mailparser";
import { PilotConfig, applyPatch, validatePatch } from "../config";
import { FormatContract, FormatContractSchema, prepareForSend, renderSubject } from "../email/format";
import { stripQuoted, verifySender } from "../email/verify";
import { EmailParse, changesToPatch, formatToPatch, parseEmail } from "../llm/emailParser";
import { Row } from "../store/types";
import { etDate, fmtIST } from "../time";
import { JobContext, JobResult, loadCalendar, loadConfig, loadContract, logEvent, metered, runOnce, tradeDate } from "./context";

export interface Outcome {
  status: "applied" | "not_applied" | "parse_error" | "unsure" | "ignored";
  text: string; // plain-language recorded outcome; acknowledgements and reports quote THIS, never intent
  config_version?: number;
  contract_version?: number;
  affectsPositions?: boolean;
}

const POSITION_KEYS = ["max_position_pct", "sector_blocklist", "ticker_blocklist", "ticker_allowlist", "source_blocklist", "flatten_all", "end_pilot_early", "max_hold_days"];

/** Describes what was STORED (the after-state read back from the saved object), not what was asked for. */
function describeChange(before: Record<string, any>, patch: Record<string, any>, after: Record<string, any>) {
  return Object.keys(patch)
    .map((k) => `${k}: ${JSON.stringify(before[k])} -> ${JSON.stringify(after[k])}`)
    .join("; ");
}

/** Decide what a verified, parsed email does. Atomic: if any part is invalid, NOTHING is applied. */
export async function applyParsed(ctx: JobContext, emailId: string, from: string, p: EmailParse, cfg: PilotConfig, cfgVersion: number, contract: FormatContract, contractVersion: number): Promise<Outcome> {
  if (p.intent === "no_change") return { status: "not_applied", text: `NOT applied: no change to the conditions was requested. Understood as: ${p.summary}` };
  if (p.forbidden_or_unsupported) return { status: "not_applied", text: `NOT applied: the request is outside what this pilot may do or outside the allowed settings (${p.unsupported_detail || p.summary}). Nothing was changed.` };
  if (p.ambiguous) return { status: "unsure", text: `NOT applied: the request was unclear, so nothing was changed. Question: ${p.clarification_question || "please state the exact setting and value."}` };

  const sources = (await ctx.store.select("sources")).map((s) => s.id);
  const rawPatch = changesToPatch(p.changes);
  const fmt = formatToPatch(p.format);
  if (!Object.keys(rawPatch).length && !Object.keys(fmt).length) return { status: "not_applied", text: `NOT applied: no supported setting was found in the email. Understood as: ${p.summary}` };

  const errors: string[] = [];
  let patch: Record<string, any> = {};
  if (Object.keys(rawPatch).length) {
    const v = validatePatch(rawPatch, sources);
    if (!v.ok) errors.push(...v.errors);
    else patch = v.patch!;
  }
  let nextContract: FormatContract | null = null;
  if (Object.keys(fmt).length) {
    const merged: any = { ...contract, ...fmt };
    if (fmt.recipients && !(Array.isArray(fmt.recipients) && fmt.recipients.length === 1 && String(fmt.recipients[0]).toLowerCase() === ctx.env.KARTHIK_EMAIL)) errors.push(`recipients: reports may only go to ${ctx.env.KARTHIK_EMAIL}`);
    if (fmt.report_send_time_ist && !(String(fmt.report_send_time_ist) >= "12:00" && String(fmt.report_send_time_ist) <= "19:50")) errors.push("report_send_time_ist: must be between 12:00 and 19:50 IST so the report arrives before the US open");
    if (fmt.report_subject_template && !/\{date\}/.test(String(fmt.report_subject_template))) merged.report_subject_template = `${fmt.report_subject_template} - {weekday} {date}`;
    if (fmt.required_tag && merged.report_subject_template && !String(merged.report_subject_template).includes(String(fmt.required_tag))) merged.report_subject_template = `${fmt.required_tag} ${merged.report_subject_template}`;
    if (fmt.required_tag && !String(merged.ack_subject_template).includes(String(fmt.required_tag))) merged.ack_subject_template = `${fmt.required_tag} Received: {subject}`;
    const pc = FormatContractSchema.safeParse(merged);
    if (!pc.success) errors.push(...pc.error.issues.map((i) => `format ${i.path.join(".")}: ${i.message}`));
    else nextContract = pc.data;
  }
  if (errors.length) return { status: "not_applied", text: `NOT applied: ${errors.join("; ")}. Nothing was changed.` };

  const parts: string[] = [];
  const out: Outcome = { status: "applied", text: "" };
  if (Object.keys(patch).length) {
    // Idempotent on retry: if this email already produced a config version (a crash after the insert), report that one.
    const prior = (await ctx.store.select("config_versions", { eq: { email_id: emailId } }))[0];
    if (prior) return { status: "applied", text: `APPLIED: conditions version ${prior.version}: ${describeChange(prior.before ?? cfg, prior.patch ?? patch, prior.config ?? cfg)}. Effective from the next job run.`, config_version: prior.version, affectsPositions: Object.keys(prior.patch ?? patch).some((k) => POSITION_KEYS.includes(k)) };
    const next = applyPatch(cfg, patch as any);
    const version = cfgVersion + 1;
    await ctx.store.insert("config_versions", { version, config: next, patch, before: cfg, source: "email", email_id: emailId, applied_by: from, effective_from: ctx.now().toISOString(), note: p.summary });
    parts.push(`conditions version ${version}: ${describeChange(cfg, patch, next)}`);
    out.config_version = version;
    out.affectsPositions = Object.keys(patch).some((k) => POSITION_KEYS.includes(k));
    if ("stop_pct" in patch || "take_profit_pct" in patch) parts.push("new stop and take-profit levels apply to new fills; existing protective orders keep their levels");
  }
  if (nextContract) {
    const cv = contractVersion + 1;
    await ctx.store.insert("format_contracts", { version: cv, contract: nextContract, source: "email", email_id: emailId });
    parts.push(`report format version ${cv}: ${describeChange(contract, fmt, nextContract)}`);
    out.contract_version = cv;
  }
  out.text = `APPLIED: ${parts.join(". ")}. Effective from the next job run.`;
  return out;
}

export async function sendTracked(ctx: JobContext, kind: "report" | "ack", dedupeKey: string, subject: string, body: string, contract: FormatContract, expectedSubject: string): Promise<{ status: string; errors: string[] }> {
  const prev = (await ctx.store.select("outbound_emails", { eq: { dedupe_key: dedupeKey } }))[0];
  if (prev?.status === "sent" || prev?.status === "dry_run") return { status: `already_${prev.status}`, errors: [] };
  const prep = prepareForSend({ kind, to: [ctx.env.KARTHIK_EMAIL], subject, body }, contract, ctx.env.KARTHIK_EMAIL, expectedSubject);
  const validation = { first: prep.first, final: prep.final, fixed: !prep.first.ok && prep.final.ok };
  let status = prep.send ? "sent" : "blocked";
  let error: string | null = prep.send ? null : `validator blocked the email: ${prep.final.errors.join("; ")}`;
  const dryEmail = ctx.env.DRY_RUN && !ctx.env.SEND_EMAIL_IN_DRY_RUN;
  if (prep.send && dryEmail) status = "dry_run";
  else if (prep.send) {
    if (!ctx.mailer) {
      status = "failed";
      error = `mailer unavailable: ${ctx.mailerError}`;
    } else {
      try {
        await ctx.mailer.send(prep.email.to[0], prep.email.subject, prep.email.body);
      } catch (e: any) {
        status = "failed";
        error = String(e?.message ?? e).slice(0, 300);
      }
    }
  }
  await ctx.store.upsert("outbound_emails", { kind, dedupe_key: dedupeKey, to_addr: prep.email.to[0], subject: prep.email.subject, body: prep.email.body, validation, status, error, sent_at: status === "sent" ? ctx.now().toISOString() : null }, "dedupe_key");
  await logEvent(ctx, { job: kind, step: `email_${status}`, input_summary: prep.email.subject, output: error ?? "ok", level: status === "sent" || status === "dry_run" ? "info" : "error" });
  return { status, errors: prep.final.errors };
}

export async function mailPollJob(ctx: JobContext, opts: { enforce?: (ctx: JobContext) => Promise<unknown>; report?: (ctx: JobContext) => Promise<unknown> } = {}): Promise<JobResult> {
  const slot = new Date(Math.floor(ctx.now().getTime() / (10 * 60_000)) * 10 * 60_000).toISOString();
  return runOnce(ctx, "mail-poll", `mail-poll:${slot}`, async () => {
    if (!ctx.mailer) throw new Error(`mailer unavailable: ${ctx.mailerError}`);
    const cursor = (await ctx.store.getState<{ uidValidity: string; lastUid: number }>("imap_cursor")) ?? { uidValidity: "", lastUid: 0 };
    const { uidValidity, messages } = await ctx.mailer.fetchSince(cursor.uidValidity && cursor.uidValidity !== "" ? cursor.lastUid : 0, 25);
    const lastUid = cursor.uidValidity === uidValidity ? cursor.lastUid : 0;
    const results: string[] = [];
    let enforce = false;
    for (const m of messages.filter((x) => x.uid > lastUid).sort((a, b) => a.uid - b.uid)) {
      const parsed = await simpleParser(m.raw);
      const messageId = parsed.messageId ?? `uid-${uidValidity}-${m.uid}`;
      const v = verifySender(m.raw, ctx.env.KARTHIK_EMAIL);
      const text = (parsed.text ?? "").slice(0, 20_000);
      let [row] = await ctx.store.insertIgnore("emails", { message_id: messageId, imap_uid: m.uid, from_addr: v.from ?? (parsed.from?.value?.[0]?.address ?? null), subject: (parsed.subject ?? "").slice(0, 300), received_at: (parsed.date ?? ctx.now()).toISOString(), auth_results: v.authResults?.slice(0, 2000) ?? null, verified: v.verified, verify_reason: v.reason, body_text: text, status: "received" }, "message_id");
      if (!row) {
        // Already seen. Resume it only if an earlier run stopped half-way (still "received"); otherwise it is done.
        const [prev] = await ctx.store.select("emails", { eq: { message_id: messageId } });
        if (!prev || prev.status !== "received") continue;
        row = prev;
      }
      let outcome: Outcome;
      if (!v.verified) {
        outcome = { status: "ignored", text: `Ignored and never acted on: ${v.reason}.` };
      } else {
        const { cfg, version } = await loadConfig(ctx);
        const { contract, version: cv } = await loadContract(ctx);
        const llm = metered(ctx, "mail-poll", cfg, etDate(ctx.now()));
        if (!llm) outcome = { status: "parse_error", text: "NOT applied: the email could not be read because the language model is unavailable. Nothing was changed. Please resend later." };
        else {
          const res = await parseEmail(llm, cfg.email_model, { subject: parsed.subject ?? "", text: stripQuoted(text), current: { ...cfg, triage_model: undefined, thesis_model: undefined, email_model: undefined } });
          if (!res.ok) outcome = { status: "parse_error", text: `NOT applied: the email could not be parsed (${res.error === "llm_killed" ? "LLM spend kill switch is active" : res.error}). Nothing was changed. Please resend with the exact setting and value.` };
          else {
            outcome = await applyParsed(ctx, row.id, v.from!, res.data, cfg, version, contract, cv);
            await ctx.store.update("emails", { id: row.id }, { parsed: res.data });
          }
        }
      }
      await ctx.store.update("emails", { id: row.id }, { status: outcome.status, outcome: outcome.text, config_version: outcome.config_version ?? null });
      await logEvent(ctx, { job: "mail-poll", step: `email_${outcome.status}`, input_summary: `from ${v.from ?? "?"} subject "${(parsed.subject ?? "").slice(0, 80)}"`, output: outcome.text, reasoning: v.reason });
      results.push(`${outcome.status}: ${(parsed.subject ?? "").slice(0, 60)}`);
      if (outcome.affectsPositions) enforce = true;
      // acknowledge ONLY verified Karthik mail; never reply to anyone else
      if (v.verified) {
        const { contract } = await loadContract(ctx);
        const subj = renderSubject(contract.ack_subject_template, etDate(ctx.now()), (parsed.subject ?? "(no subject)").slice(0, 120));
        const body = [`Received your email "${parsed.subject ?? "(no subject)"}" at ${fmtIST(parsed.date ?? ctx.now())}.`, "", `Outcome: ${outcome.text}`, "", outcome.status === "applied" ? "It will also be listed in tonight's evening report." : "Nothing changed. It will also be listed in tonight's evening report.", "", "Paper money, not investment advice."].join("\n");
        const s = await sendTracked(ctx, "ack", `ack:${row.id}`, subj, body, contract, subj);
        await ctx.store.update("emails", { id: row.id }, { ack_sent: s.status === "sent" });
      }
    }
    // Retry acknowledgements that failed to send (mailbox hiccup) for verified emails from the last 3 days.
    const since = new Date(ctx.now().getTime() - 3 * 86_400_000).toISOString();
    for (const e of await ctx.store.select("emails", { eq: { verified: true, ack_sent: false }, gte: { received_at: since }, limit: 20 })) {
      const [ob] = await ctx.store.select("outbound_emails", { eq: { dedupe_key: `ack:${e.id}` } });
      if (!ob || ob.status !== "failed") continue;
      const { contract } = await loadContract(ctx);
      const r = await sendTracked(ctx, "ack", `ack:${e.id}`, ob.subject, ob.body, contract, ob.subject);
      await ctx.store.update("emails", { id: e.id }, { ack_sent: r.status === "sent" });
      results.push(`ack retry ${r.status}: ${String(e.subject ?? "").slice(0, 60)}`);
    }
    if (messages.length) await ctx.store.setState("imap_cursor", { uidValidity, lastUid: Math.max(lastUid, ...messages.map((m) => m.uid)) });
    if (enforce && opts.enforce) await opts.enforce(ctx);
    // optional earlier report time from a verified format change
    let reportTriggered = false;
    const { contract } = await loadContract(ctx);
    if (contract.report_send_time_ist && opts.report) {
      const ist = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(ctx.now());
      const cal = await loadCalendar(ctx);
      const d = tradeDate(ctx);
      const sent = (await ctx.store.select("outbound_emails", { eq: { dedupe_key: `report:${d}` } }))[0];
      if (cal.isTradingDay(d) && ist >= contract.report_send_time_ist && ist <= "19:55" && !sent) {
        await opts.report(ctx);
        reportTriggered = true;
      }
    }
    return { done: true, summary: { fetched: messages.length, results, enforce, reportTriggered } };
  });
}

export type { Row };
