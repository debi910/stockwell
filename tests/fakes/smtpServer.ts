// A stand-in for Gmail's mail server, for tests: speaks enough SMTP (EHLO, AUTH PLAIN, MAIL, RCPT, DATA, RSET,
// QUIT), checks the app password, and keeps every message it is given. Plain TCP on 127.0.0.1 (no TLS).
import net from 'node:net';
import type { Connect, MailConnection } from '../../src/server/mail/smtp';

export interface FakeMail { from: string; to: string[]; data: string; subject: string; text: string; html: string }
export interface FakeSmtp {
  port: number;
  mails: FakeMail[];
  logins: number;
  /** Connections made (one per run is expected). */
  connections: number;
  user: string;
  pass: string;
  /** Addresses refused at RCPT TO (550), as a server does for a mailbox that does not exist. */
  refuse: Set<string>;
  /** After this many messages, answer "daily limit exceeded" (Gmail's 550 5.4.5). */
  limit: number;
  /** Sends the wrong-kind-of-password answer Gmail gives for a normal password (534 5.7.9). */
  wantAppPassword: boolean;
  close(): Promise<void>;
}

function decodePart(raw: string, type: string): string {
  const m = new RegExp(`Content-Type: ${type}; charset=UTF-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+?)\\r\\n--`).exec(raw);
  return m ? Buffer.from(m[1].replace(/\r\n/g, ''), 'base64').toString('utf8') : '';
}
function decodeSubject(raw: string): string {
  const m = /^Subject: (.*(?:\r\n .*)*)/m.exec(raw);
  if (!m) return '';
  return m[1].split('\r\n ').map((w) => {
    const e = /^=\?UTF-8\?B\?(.*)\?=$/.exec(w.trim());
    return e ? Buffer.from(e[1], 'base64').toString('utf8') : w;
  }).join('');
}

export async function startFakeSmtp(o: { user?: string; pass?: string } = {}): Promise<FakeSmtp> {
  const state: FakeSmtp = {
    port: 0, mails: [], logins: 0, connections: 0, user: o.user ?? 'knopff.firm@gmail.com', pass: o.pass ?? 'abcdefghijklmnop',
    refuse: new Set(), limit: Infinity, wantAppPassword: false, close: async () => {},
  };
  const server = net.createServer((sock) => {
    state.connections++;
    let buf = '';
    let authed = false;
    let inData = false;
    let data = '';
    let from = '';
    let to: string[] = [];
    const say = (l: string) => sock.write(`${l}\r\n`);
    say('220 fake.gmail ESMTP ready');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data += buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          if (state.mails.length >= state.limit) { say('550 5.4.5 Daily user sending limit exceeded.'); }
          else {
            const raw = data.replace(/\r\n\.\./g, '\r\n.');
            state.mails.push({ from, to, data: raw, subject: decodeSubject(raw), text: decodePart(raw, 'text/plain'), html: decodePart(raw, 'text/html') });
            say('250 2.0.0 OK queued');
          }
          data = ''; from = ''; to = [];
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') { sock.write('250-fake.gmail at your service\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME\r\n'); }
        else if (line.startsWith('AUTH PLAIN ')) {
          const [, u, p] = Buffer.from(line.slice(11), 'base64').toString('utf8').split('\u0000');
          if (state.wantAppPassword) say('534-5.7.9 Application-specific password required.\r\n534 5.7.9 Learn more at https://support.google.com/mail/?p=InvalidSecondFactor');
          else if (u === state.user && p === state.pass) { authed = true; state.logins++; say('235 2.7.0 Accepted'); }
          else say('535-5.7.8 Username and Password not accepted.\r\n535 5.7.8 https://support.google.com/mail/?p=BadCredentials');
        } else if (cmd === 'MAIL') {
          if (!authed) say('530 5.7.0 Authentication Required');
          else { from = /<(.*)>/.exec(line)?.[1] ?? ''; to = []; say('250 2.1.0 OK'); }
        } else if (cmd === 'RCPT') {
          const a = /<(.*)>/.exec(line)?.[1] ?? '';
          if (state.refuse.has(a)) say('550-5.1.1 The email account that you tried to reach does not exist.\r\n550 5.1.1 Please check the address.');
          else { to.push(a); say('250 2.1.5 OK'); }
        } else if (cmd === 'DATA') {
          if (!to.length) say('503 5.5.1 RCPT first');
          else { inData = true; say('354 Go ahead'); }
        } else if (cmd === 'RSET') { from = ''; to = []; say('250 2.1.5 Flushed'); }
        else if (cmd === 'QUIT') { say('221 2.0.0 closing connection'); sock.end(); return; }
        else say('502 5.5.1 Unrecognized command.');
      }
    });
    sock.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  state.port = (server.address() as net.AddressInfo).port;
  state.close = () => new Promise((r) => server.close(() => r()));
  return state;
}

/** A Connect for tests in Node: plain TCP to the stand-in (the host and TLS flag are ignored). */
export function nodeConnect(port: number): Connect {
  return async () => {
    const sock = net.connect(port, '127.0.0.1');
    await new Promise<void>((res, rej) => { sock.once('connect', () => res()); sock.once('error', rej); });
    const queue: (string | null)[] = [];
    let waiting: ((v: string | null) => void) | null = null;
    const push = (v: string | null) => { if (waiting) { const w = waiting; waiting = null; w(v); } else queue.push(v); };
    sock.on('data', (d) => push(d.toString('utf8')));
    sock.on('end', () => push(null));
    sock.on('error', () => push(null));
    const conn: MailConnection = {
      write: (t) => new Promise((res, rej) => sock.write(t, (e) => (e ? rej(e) : res()))),
      read: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((res) => { waiting = res; })),
      close: async () => { sock.destroy(); },
    };
    return conn;
  };
}
