// Outgoing email: sign-in codes, invites and email alerts.
//   SMTP (any mailbox, e.g. Gmail with an app password) when SMTP_HOST, SMTP_USER and SMTP_PASS are set;
//   otherwise Resend when RESEND_API_KEY is set; otherwise not configured.
// SMTP_PORT defaults to 465 (TLS from the start); 587 uses STARTTLS. TLS is always required.
// Gmail allows about 500 messages a day per account: fine for sign-in codes, move to Resend or a
// sending domain before volume grows.

import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

import { env } from './env.ts';

export interface MailMessage { to: string; subject: string; text: string }
export type MailSender = (m: MailMessage) => Promise<void>;

const SMTP = () => ({
  host: (process.env.SMTP_HOST ?? '').trim(),
  port: Number(process.env.SMTP_PORT || 465),
  user: (process.env.SMTP_USER ?? '').trim(),
  pass: process.env.SMTP_PASS ?? ''
});

export const smtpConfigured = (): boolean => { const s = SMTP(); return Boolean(s.host && s.user && s.pass); };
export const mailConfigured = (): boolean => smtpConfigured() || Boolean(env.resendApiKey);

// Defaults to the SMTP mailbox itself: Gmail rewrites any other From address anyway.
export function mailFrom(): string {
  if (process.env.EMAIL_FROM) return process.env.EMAIL_FROM;
  const s = SMTP();
  return smtpConfigured() ? `Nazar <${s.user}>` : env.emailFrom;
}

// One transporter per serverless instance, keyed by its settings so a changed env rebuilds it.
const KEY = Symbol.for('nazar.web.smtp');
type G = typeof globalThis & { [KEY]?: { sig: string; t: Transporter } };

function transporter(): Transporter {
  const s = SMTP();
  const sig = `${s.host}:${s.port}:${s.user}`;
  const g = globalThis as G;
  if (g[KEY]?.sig === sig) return g[KEY]!.t;
  const t = nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.port === 465,
    requireTLS: true,
    auth: { user: s.user, pass: s.pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000
  });
  g[KEY] = { sig, t };
  return t;
}

async function viaResend(m: MailMessage): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.resendApiKey}` },
    body: JSON.stringify({ from: mailFrom(), to: [m.to], subject: m.subject, text: m.text }),
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) throw new Error(`resend ${res.status}`);
}

export const sendMail: MailSender = async (m) => {
  if (smtpConfigured()) {
    // Header injection guard: a subject or address must be one line.
    if (/[\r\n]/.test(m.to) || /[\r\n]/.test(m.subject)) throw new Error('invalid email header');
    await transporter().sendMail({ from: mailFrom(), to: m.to, subject: m.subject, text: m.text });
    return;
  }
  if (env.resendApiKey) return viaResend(m);
  throw new Error('email is not configured (set SMTP_HOST/SMTP_USER/SMTP_PASS or RESEND_API_KEY)');
};
