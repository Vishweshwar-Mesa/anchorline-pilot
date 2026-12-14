export interface InboundRaw {
  uid: number;
  raw: string;
}

export interface Mailer {
  /** New INBOX messages with UID > sinceUid (max `limit`). Returns uidValidity so a mailbox reset is detected. */
  fetchSince(sinceUid: number, limit: number): Promise<{ uidValidity: string; messages: InboundRaw[] }>;
  send(to: string, subject: string, text: string): Promise<{ messageId: string }>;
}

export class GmailMailer implements Mailer {
  constructor(private user: string, private pass: string) {
    if (!user || !pass) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD not set");
  }
  static fromEnv(env: NodeJS.ProcessEnv = process.env) {
    return new GmailMailer(env.GMAIL_USER ?? "", env.GMAIL_APP_PASSWORD ?? "");
  }
  async fetchSince(sinceUid: number, limit: number) {
    const { ImapFlow } = await import("imapflow");
    const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: this.user, pass: this.pass }, logger: false });
    await client.connect();
    const messages: InboundRaw[] = [];
    let uidValidity = "";
    const lock = await client.getMailboxLock("INBOX");
    try {
      const mb: any = client.mailbox;
      uidValidity = String(mb?.uidValidity ?? "");
      for await (const msg of client.fetch(`${sinceUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
        if (msg.uid <= sinceUid) continue; // IMAP returns the last message for N:* when N > max
        messages.push({ uid: msg.uid, raw: msg.source ? msg.source.toString("utf8") : "" });
        if (messages.length >= limit) break;
      }
    } finally {
      lock.release();
      await client.logout().catch(() => undefined);
    }
    return { uidValidity, messages };
  }
  async send(to: string, subject: string, text: string) {
    const nodemailer = await import("nodemailer");
    const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: this.user, pass: this.pass } });
    const info = await t.sendMail({ from: `Anchorline Pilot <${this.user}>`, to, subject, text });
    return { messageId: String(info.messageId) };
  }
}

export class MockMailer implements Mailer {
  inbox: InboundRaw[] = [];
  sent: { to: string; subject: string; text: string }[] = [];
  failSend = false;
  async fetchSince(sinceUid: number, limit: number) {
    return { uidValidity: "1", messages: this.inbox.filter((m) => m.uid > sinceUid).slice(0, limit) };
  }
  async send(to: string, subject: string, text: string) {
    if (this.failSend) throw new Error("mock smtp down");
    this.sent.push({ to, subject, text });
    return { messageId: `<mock-${this.sent.length}@local>` };
  }
}
