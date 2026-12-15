import { z } from "zod";
import { weekdayLabel } from "../time";

/**
 * Format contract: every format rule from the brief or a verified Karthik email.
 * The validator runs BEFORE every send; a failing email is auto-fixed and re-validated, never sent as is.
 */
export const FormatContractSchema = z
  .object({
    report_subject_template: z.string().min(5).max(200), // tokens: {weekday} {date}
    ack_subject_template: z.string().min(5).max(200), // tokens: {subject}
    required_tag: z.string().max(60).nullable(), // e.g. "[Anchorline Pilot]" must appear in every subject
    recipients: z.array(z.string().email()).min(1).max(1),
    report_send_time_ist: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), // optional extra send time; must be before 19:55 IST
    required_sections: z.array(z.string().min(2).max(60)).max(12),
    max_words: z.number().int().min(50).max(3000),
  })
  .strict();
export type FormatContract = z.infer<typeof FormatContractSchema>;

export const REPORT_SECTIONS = ["Summary", "Bought", "Sold", "Earlier trades", "Not done and why", "Conditions and emails", "Costs", "System health"];

export function defaultContract(karthik: string): FormatContract {
  return {
    report_subject_template: "[Anchorline Pilot] Evening report - {weekday} {date}",
    ack_subject_template: "[Anchorline Pilot] Received: {subject}",
    required_tag: "[Anchorline Pilot]",
    recipients: [karthik],
    report_send_time_ist: null,
    required_sections: REPORT_SECTIONS,
    max_words: 900,
  };
}

export function renderSubject(template: string, date: string, subject = ""): string {
  const wl = weekdayLabel(date); // "Tue, 15 Dec 2026"
  const [weekday, rest] = wl.split(", ");
  return template.replaceAll("{weekday}", weekday).replaceAll("{date}", rest ?? date).replaceAll("{subject}", subject).trim();
}

export interface OutgoingEmail {
  kind: "report" | "ack";
  to: string[];
  subject: string;
  body: string;
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/sk-ant-[A-Za-z0-9_-]{10,}/, "Anthropic key"],
  [/AIza[0-9A-Za-z_-]{30,}/, "Google API key"],
  [/\bAQ\.[0-9A-Za-z_.-]{30,}/, "Google API key"],
  [/\b(PK|AK)[A-Z0-9]{16,}\b/, "Alpaca key id"],
  [/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/, "JWT / service key"],
  [/account (number|no\.?)\s*[:#]?\s*[A-Z0-9]{6,}/i, "account number"],
];

export function validateOutgoing(e: OutgoingEmail, c: FormatContract, karthik: string, expectedSubject?: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const allowed = karthik.toLowerCase();
  if (e.to.length !== 1 || e.to[0].toLowerCase() !== allowed) errors.push(`recipient must be exactly ${allowed}`);
  if (!c.recipients.map((r) => r.toLowerCase()).includes(e.to[0]?.toLowerCase())) errors.push("recipient not in format contract");
  if (c.required_tag && !e.subject.includes(c.required_tag)) errors.push(`subject missing required tag ${c.required_tag}`);
  if (expectedSubject !== undefined && e.subject !== expectedSubject) errors.push(`subject "${e.subject}" does not match contract "${expectedSubject}"`);
  if (!e.body.trim()) errors.push("body is empty");
  if (/[—–]/.test(e.body) || /[—–]/.test(e.subject)) errors.push("contains an em or en dash (voice rule)");
  if (e.kind === "report") {
    for (const s of c.required_sections) if (!new RegExp(`^${escapeRe(s)}\\b`, "m").test(e.body)) errors.push(`missing section "${s}"`);
    if (!/paper money/i.test(e.body)) errors.push("missing paper-money notice");
  }
  const words = e.body.split(/\s+/).filter(Boolean).length;
  if (words > c.max_words) errors.push(`body has ${words} words (max ${c.max_words})`);
  for (const [re, label] of SECRET_PATTERNS) if (re.test(e.body) || re.test(e.subject)) errors.push(`possible secret in email: ${label}`);
  for (const v of secretValues()) if (e.body.includes(v) || e.subject.includes(v)) errors.push("email contains a configured secret value");
  return { ok: errors.length === 0, errors };
}

/** Exact values of configured secrets (never logged); an email containing any of them is blocked. */
export function secretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return ["ALPACA_KEY_ID", "ALPACA_SECRET_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "FINNHUB_API_KEY", "DATABASE_URL", "GMAIL_APP_PASSWORD", "CRON_SECRET"]
    .map((k) => env[k])
    .filter((v): v is string => !!v && v.length >= 8);
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Deterministic fixer for the fixable failures. Anything unfixable stays failing and the email is blocked. */
export function autoFix(e: OutgoingEmail, c: FormatContract, karthik: string, expectedSubject?: string): OutgoingEmail {
  let body = e.body.replace(/\s*[—–]\s*/g, ", ");
  let subject = dashFix(expectedSubject ?? e.subject);
  if (c.required_tag && !subject.includes(c.required_tag)) subject = `${c.required_tag} ${subject}`;
  if (e.kind === "report") {
    for (const s of c.required_sections) if (!new RegExp(`^${escapeRe(s)}\\b`, "m").test(body)) body += `\n\n${s}\nNothing to report.`;
    if (!/paper money/i.test(body)) body += "\n\nPaper money, not investment advice.";
  }
  body = trimToLimit(body, c.max_words);
  return { ...e, to: [karthik.toLowerCase()], subject, body };
}

export const dashFix = (s: string) => s.replace(/\s*[—–]\s*/g, " - ");

/**
 * Over the word limit: shorten the longest bullet lists (lines starting "- "), keeping every heading,
 * every non-bullet line and the first bullets of each list, and say how many were cut. Never invents content.
 */
export function trimToLimit(body: string, maxWords: number): string {
  const count = (t: string) => t.split(/\s+/).filter(Boolean).length;
  let lines = body.split("\n");
  for (let guard = 0; guard < 200 && count(lines.join("\n")) > maxWords; guard++) {
    // find the longest run of bullet lines
    let best = { start: -1, len: 0 };
    for (let i = 0; i < lines.length; ) {
      if (lines[i].startsWith("- ") && !/ more (lines|items) cut/.test(lines[i])) {
        let j = i;
        while (j < lines.length && lines[j].startsWith("- ") && !/ more (lines|items) cut/.test(lines[j])) j++;
        if (j - i > best.len) best = { start: i, len: j - i };
        i = j;
      } else i++;
    }
    if (best.len <= 2) break; // nothing sensible left to trim; validator will block
    const cutAt = best.start + best.len - 1;
    const marker = lines[cutAt + 1]?.match(/^- (\d+) more items cut/);
    const already = marker ? Number(marker[1]) : 0;
    lines.splice(cutAt, marker ? 2 : 1, `- ${already + 1} more items cut to fit the email; see the dashboard.`);
  }
  return lines.join("\n");
}

/** Validate; if it fails, fix and re-validate. Returns the email to send, or blocked with errors. */
export function prepareForSend(e: OutgoingEmail, c: FormatContract, karthik: string, expectedSubject?: string): { send: boolean; email: OutgoingEmail; first: { ok: boolean; errors: string[] }; final: { ok: boolean; errors: string[] } } {
  const first = validateOutgoing(e, c, karthik, expectedSubject);
  if (first.ok) return { send: true, email: e, first, final: first };
  const fixed = autoFix(e, c, karthik, expectedSubject);
  // the fixer normalises dashes (and adds the tag) in the subject, so compare against the same normalised contract subject
  let exp = expectedSubject === undefined ? undefined : dashFix(expectedSubject);
  if (exp !== undefined && c.required_tag && !exp.includes(c.required_tag)) exp = `${c.required_tag} ${exp}`;
  const final = validateOutgoing(fixed, c, karthik, exp);
  return { send: final.ok, email: fixed, first, final };
}
