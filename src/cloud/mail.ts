// The connection to the mail server, for Stockwell Cloud: Cloudflare's TCP sockets, with TLS from the start
// (Gmail's port 465). Free on every Cloudflare plan; only port 25 is closed to Workers, and it is not used.
import { connect as cfConnect } from 'cloudflare:sockets';
import type { Connect, MailConnection, MailServer } from '../server/mail/smtp';
import { GMAIL } from '../server/mail/smtp';
import type { CloudEnv } from './env';

export const cloudConnect: Connect = async (host, port, tls) => {
  const socket = cfConnect({ hostname: host, port }, { secureTransport: tls ? 'on' : 'off', allowHalfOpen: false });
  await socket.opened;
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const decoder = new TextDecoder();
  const enc = new TextEncoder();
  const conn: MailConnection = {
    write: (t) => writer.write(enc.encode(t)),
    read: async () => {
      const { value, done } = await reader.read();
      return done ? null : decoder.decode(value, { stream: true });
    },
    close: async () => {
      try { writer.releaseLock(); reader.releaseLock(); } catch { /* already released */ }
      await socket.close();
    },
  };
  return conn;
};

/** Gmail, unless a test points Stockwell at its own stand-in (SMTP_HOST/SMTP_PORT/SMTP_TLS, never set in real use). */
export function mailServer(env: CloudEnv): MailServer {
  if (!env.SMTP_HOST) return GMAIL;
  return { host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || 465, tls: env.SMTP_TLS !== 'off' };
}
