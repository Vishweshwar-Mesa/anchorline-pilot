/**
 * Sender verification. Only acts on mail that is:
 *  1. From exactly KARTHIK_EMAIL (single address, no display-name tricks), AND
 *  2. Authenticated in the TOPMOST Authentication-Results header added by Gmail (authserv-id mx.google.com),
 *     with dkim=pass or spf=pass whose domain ALIGNS with the From domain (same domain or its parent org domain).
 * Why alignment: pg27.mesaschool.co publishes DMARC p=none, so Gmail delivers spoofed mail; a spoofer can get
 * dkim=pass for their own domain. Requiring alignment closes that hole. See docs/decisions/0005-email-trust.md.
 */

export interface VerifyResult {
  verified: boolean;
  reason: string;
  from: string | null;
  authResults: string | null;
}

/** Unfold RFC 5322 headers from the raw message (everything before the first blank line). */
export function parseHeaders(raw: string): { name: string; value: string }[] {
  const head = raw.split(/\r?\n\r?\n/)[0] ?? "";
  const lines = head.split(/\r?\n/);
  const out: { name: string; value: string }[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1].value += " " + line.trim();
    else {
      const i = line.indexOf(":");
      if (i > 0) out.push({ name: line.slice(0, i).trim().toLowerCase(), value: line.slice(i + 1).trim() });
    }
  }
  return out;
}

export function extractAddresses(fromHeader: string): string[] {
  const found = fromHeader.match(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  return [...new Set(found.map((a) => a.toLowerCase()))];
}

function aligned(domain: string | undefined, fromDomain: string): boolean {
  if (!domain) return false;
  const d = domain.toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  const org = fromDomain.split(".").slice(-2).join(".");
  return d === fromDomain || d === org || fromDomain.endsWith("." + d);
}

export function verifySender(raw: string, karthik: string, trustedAuthServ = "mx.google.com"): VerifyResult {
  const headers = parseHeaders(raw);
  const fromHeaders = headers.filter((h) => h.name === "from");
  if (fromHeaders.length !== 1) return { verified: false, reason: `expected exactly one From header, found ${fromHeaders.length}`, from: null, authResults: null };
  const addrs = extractAddresses(fromHeaders[0].value);
  const from = addrs[0] ?? null;
  const ar = headers.find((h) => h.name === "authentication-results") ?? null; // topmost = added by our receiving server
  const authResults = ar?.value ?? null;
  if (addrs.length !== 1 || from !== karthik.toLowerCase()) return { verified: false, reason: `sender ${from ?? "unknown"} is not the Karthik address`, from, authResults };
  if (!authResults) return { verified: false, reason: "no Authentication-Results header", from, authResults };
  const authserv = authResults.split(";")[0].trim().toLowerCase();
  if (authserv !== trustedAuthServ) return { verified: false, reason: `topmost Authentication-Results not from ${trustedAuthServ} (got ${authserv})`, from, authResults };
  const fromDomain = from.split("@")[1];
  // RFC 8601 comments "( ... )" can carry attacker-chosen text (Gmail echoes the envelope sender there): drop them,
  // then read properties only from each method's own clause.
  let clean = authResults;
  for (let k = 0; k < 5 && /\([^()]*\)/.test(clean); k++) clean = clean.replace(/\([^()]*\)/g, " ");
  const dkimPass = [...clean.matchAll(/dkim=pass[^;]*?header\.(?:i|d)=@?([A-Za-z0-9.-]+)/gi)].map((m) => m[1]);
  const spfPass = [...clean.matchAll(/spf=pass\s+smtp\.mailfrom=(?:"[^"]*"|[^@\s;"]*)@([A-Za-z0-9.-]+)|spf=pass\s+smtp\.mailfrom=([A-Za-z0-9.-]+)(?=[\s;]|$)/gi)].map((m) => [m[0], m[1] ?? m[2]] as const).map((m) => m[1]);
  const dkimOk = dkimPass.some((d) => aligned(d, fromDomain));
  const spfOk = spfPass.some((d) => aligned(d, fromDomain));
  if (dkimOk || spfOk) return { verified: true, reason: `${dkimOk ? "dkim=pass" : ""}${dkimOk && spfOk ? " and " : ""}${spfOk ? "spf=pass" : ""} aligned with ${fromDomain}`, from, authResults };
  const anyPass = dkimPass.length || spfPass.length;
  return { verified: false, reason: anyPass ? `dkim/spf passed only for unaligned domain(s) ${[...dkimPass, ...spfPass].join(", ")}` : "no dkim=pass or spf=pass", from, authResults };
}

/** Keep only the new text of a reply: drop quoted lines and everything after a reply marker. */
export function stripQuoted(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const l of lines) {
    if (/^On .+wrote:\s*$/.test(l) || /^-{2,}\s*Original Message/i.test(l) || /^From: .+/.test(l) && out.length > 0) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join("\n").trim();
}
