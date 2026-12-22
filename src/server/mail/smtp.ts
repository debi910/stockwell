// A small SMTP client: logs in to the firm's own mail account (Gmail with an app password) and hands it the
// messages, all over one connection. The connection itself comes from the host: Cloudflare's TCP sockets in the
// cloud (src/cloud/mail.ts), a plain socket in tests. Implicit TLS on port 465 is the only kind used for real mail.

export interface MailConnection {
  write(text: string): Promise<void>;
  /** The next piece of what the server sent, or null once it has closed the connection. */
  read(): Promise<string | null>;
  close(): Promise<void>;
}
export type Connect = (host: string, port: number, tls: boolean) => Promise<MailConnection>;

export interface MailAccount { user: string; pass: string }
export interface MailServer { host: string; port: number; tls: boolean }
export const GMAIL: MailServer = { host: 'smtp.gmail.com', port: 465, tls: true };

/** An SMTP answer the mail server gave that was not what was wanted. */
export class SmtpError extends Error {
  constructor(public code: number, public reply: string, public stage: string) {
    super(`${stage}: ${code} ${reply}`);
  }
  /** The server refused this message (or one address of it), but the connection is fine for the next one. */
  get permanentForMessage() { return this.code >= 500 && this.stage !== 'login' && this.stage !== 'hello' && !this.quota; }
  /** Gmail's daily limit (550 5.4.5) or "too many": nothing more goes today. */
  get quota() { return /5\.4\.5|4\.7\.28|daily|limit exceeded|quota/i.test(this.reply); }
}

/** What went wrong, said for the person at the screen (Google's own words stay in the log). */
export function explainSmtp(e: unknown): string {
  if (e instanceof SmtpError) {
    const r = e.reply.toLowerCase();
    if (e.stage === 'login') {
      if (r.includes('application-specific password required') || r.includes('5.7.9')) return 'Google wants an app password here, not the normal Gmail password. Make one (steps below) and paste it.';
      if (e.code === 535 || r.includes('username and password not accepted') || r.includes('badcredentials')) return 'Google did not accept the Gmail address and app password. Check the address, make a new app password and paste it again.';
      return `Google refused the login (${e.code}). Check the Gmail address and app password.`;
    }
    if (r.includes('daily') && (r.includes('limit') || r.includes('quota'))) return 'Gmail\'s daily sending limit is used up. The rest go tomorrow.';
    if (e.stage === 'recipient') return `The address was refused (${e.code}): ${e.reply.slice(0, 160)}`;
    return `The mail server said no (${e.code}): ${e.reply.slice(0, 160)}`;
  }
  const m = (e as Error)?.message ?? String(e);
  if (/timed out/i.test(m)) return 'The mail server did not answer in time. It is tried again next time.';
  return `Could not reach the mail server: ${m.slice(0, 160)}`;
}

export interface OutgoingMail {
  from: string;
  to: string[];
  /** The whole message, headers and body, with CRLF line ends (see mime.ts). */
  data: string;
}

/** One logged-in session with the mail server: send any number of messages, then close. */
export class SmtpSession {
  private buf = '';
  private constructor(private conn: MailConnection, private timeoutMs: number) {}

  static async open(connect: Connect, server: MailServer, account: MailAccount, o: { timeoutMs?: number; hello?: string } = {}): Promise<SmtpSession> {
    const timeoutMs = o.timeoutMs ?? 20_000;
    const conn = await withTimeout(connect(server.host, server.port, server.tls), timeoutMs, 'Connecting to the mail server');
    const s = new SmtpSession(conn, timeoutMs);
    try {
      await s.expect([220], 'hello');
      await s.command(`EHLO ${o.hello ?? 'stockwell.local'}`, [250], 'hello');
      // AUTH PLAIN: the address and app password in one line, as Gmail (and most servers) accept.
      const token = base64(`\u0000${account.user}\u0000${account.pass}`);
      await s.command(`AUTH PLAIN ${token}`, [235], 'login');
    } catch (e) {
      await s.close();
      throw e;
    }
    return s;
  }

  /** Sends one message. A refusal of this message (a bad address) is thrown as SmtpError; the session stays usable. */
  async send(m: OutgoingMail): Promise<void> {
    if (!m.to.length) throw new Error('No address to send to.');
    for (const a of [m.from, ...m.to]) if (/[\r\n<>]/.test(a)) throw new Error(`The address "${a}" is not allowed.`);
    try {
      await this.command(`MAIL FROM:<${m.from}>`, [250], 'sender');
      for (const to of m.to) await this.command(`RCPT TO:<${to}>`, [250, 251], 'recipient');
      await this.command('DATA', [354], 'data');
      await this.write(`${dotStuff(m.data)}\r\n.\r\n`);
      await this.expect([250], 'data');
    } catch (e) {
      // Start the next message clean (a refused address leaves the half-made one open).
      if (e instanceof SmtpError && e.code < 600) { try { await this.command('RSET', [250], 'reset'); } catch { /* the next send will say */ } }
      throw e;
    }
  }

  async close(): Promise<void> {
    try { await withTimeout(this.write('QUIT\r\n'), 2000, 'QUIT'); } catch { /* closing anyway */ }
    try { await this.conn.close(); } catch { /* already closed */ }
  }

  private async write(t: string) { await withTimeout(this.conn.write(t), this.timeoutMs, 'Sending to the mail server'); }

  private async command(line: string, ok: number[], stage: string) {
    await this.write(`${line}\r\n`);
    return this.expect(ok, stage);
  }

  /** Reads one whole reply (all its "250-" lines up to the "250 " one) and checks its code. */
  private async expect(ok: number[], stage: string): Promise<string> {
    const lines: string[] = [];
    for (;;) {
      const nl = this.buf.indexOf('\n');
      if (nl < 0) {
        const more = await withTimeout(this.conn.read(), this.timeoutMs, 'Waiting for the mail server');
        if (more === null) throw new SmtpError(421, 'The mail server closed the connection.', stage);
        this.buf += more;
        if (this.buf.length > 64 * 1024) throw new SmtpError(500, 'The mail server sent an answer too long to read.', stage);
        continue;
      }
      const line = this.buf.slice(0, nl).replace(/\r$/, '');
      this.buf = this.buf.slice(nl + 1);
      lines.push(line);
      if (!/^\d{3}-/.test(line)) break;
    }
    const last = lines[lines.length - 1];
    const code = Number(last.slice(0, 3));
    const text = lines.map((l) => l.slice(4)).join(' ').trim();
    if (!ok.includes(code)) throw new SmtpError(Number.isFinite(code) ? code : 500, text || last, stage);
    return text;
  }
}

/** A line of the message that starts with a dot gets a second one, so it is not read as the end (RFC 5321 4.5.2). */
export function dotStuff(data: string): string {
  const crlf = data.replace(/\r?\n/g, '\r\n');
  return crlf.replace(/(^|\r\n)\./g, '$1..');
}

export function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, reject) => { t = setTimeout(() => reject(new Error(`${what} timed out`)), ms); }),
  ]);
}
