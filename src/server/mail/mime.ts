// Builds an email (RFC 5322 + MIME): a plain-text and an HTML version of the same message, both in UTF-8 and
// base64, so ₹, Hindi or Odia names and long lines all arrive as written.
import { base64 } from './smtp';

export interface MailContent {
  fromName: string;
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  /** For the Message-ID: the sending account's domain. */
  domain?: string;
  date?: Date;
}

/** A header value in plain ASCII as is, otherwise as RFC 2047 encoded words (each under the 75-character limit). */
export function encodeHeader(v: string): string {
  const clean = v.replace(/[\r\n]+/g, ' ');
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  // Split on whole characters, about 40 bytes of UTF-8 each, so no letter is cut in two.
  const parts: string[] = [];
  let cur = '';
  for (const ch of clean) {
    if (new TextEncoder().encode(cur + ch).length > 40) { parts.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts.map((p) => `=?UTF-8?B?${base64(p)}?=`).join('\r\n ');
}

/** "Name" <address>, with the name quoted or encoded as needed. */
export function mailbox(name: string, address: string): string {
  const n = name.replace(/[\r\n"\\]/g, ' ').trim();
  if (!n) return `<${address}>`;
  return /^[\x20-\x7e]*$/.test(n) ? `"${n}" <${address}>` : `${encodeHeader(n)} <${address}>`;
}

const wrap76 = (b64: string) => b64.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');

/** RFC 5322 date, as mail programs show it. */
function mailDate(d: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]}, ${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

function randomHex(n: number) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function buildMessage(m: MailContent): string {
  const boundary = `=_stockwell_${randomHex(12)}`;
  const domain = m.domain || m.from.split('@')[1] || 'stockwell.local';
  const headers = [
    `From: ${mailbox(m.fromName, m.from)}`,
    `To: ${m.to.join(', ')}`,
    ...(m.replyTo ? [`Reply-To: ${m.replyTo}`] : []),
    `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${mailDate(m.date ?? new Date())}`,
    `Message-ID: <${randomHex(16)}@${domain}>`,
    'MIME-Version: 1.0',
    // Marks it as an automatic message, so out-of-office replies do not answer it.
    'Auto-Submitted: auto-generated',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) => [
    `--${boundary}`,
    `Content-Type: ${type}; charset=UTF-8`,
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(base64(body.replace(/\r?\n/g, '\r\n'))),
  ].join('\r\n');
  return [...headers, '', part('text/plain', m.text), part('text/html', m.html), `--${boundary}--`, ''].join('\r\n');
}

/** Checks and tidies one or more addresses typed into a box (comma, semicolon or space between them). */
export function parseAddresses(raw: unknown, max = 5): { list: string[]; bad: string[] } {
  if (raw === undefined || raw === null) return { list: [], bad: [] };
  const parts = String(raw).split(/[\s,;]+/).map((x) => x.trim().replace(/^<|>$/g, '')).filter(Boolean);
  const list: string[] = [];
  const bad: string[] = [];
  for (const p of parts) {
    if (isEmail(p)) { const a = p.toLowerCase(); if (!list.includes(a)) list.push(a); } else bad.push(p);
  }
  if (list.length > max) bad.push(`(more than ${max} addresses)`);
  return { list: list.slice(0, max), bad };
}

export function isEmail(a: string): boolean {
  return a.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(a)
    && !a.includes('..') && !a.startsWith('.') && !a.split('@')[0].endsWith('.');
}

export const escHtml = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
