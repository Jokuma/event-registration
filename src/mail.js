// Sends email over SMTP straight from the Worker (no paid email service).
// Default is Gmail with an app password. Any SMTP provider works.
import { connect } from 'cloudflare:sockets';
import { qrPng } from './qr.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Email settings come from the dashboard (saved in the database). Developers can
 * instead set SMTP_USER / SMTP_PASSWORD as Cloudflare secrets, which then win.
 * Returns null when email is not connected.
 */
export function mailConfig(env, saved) {
  if (env.SMTP_USER && env.SMTP_PASSWORD) {
    return { user: env.SMTP_USER, password: env.SMTP_PASSWORD, host: env.SMTP_HOST, port: env.SMTP_PORT,
      from: env.FROM_EMAIL, source: 'env' };
  }
  if (!saved) return null;
  try { return { ...JSON.parse(saved), source: 'dashboard' }; } catch { return null; }
}

// The event time is stored as typed ('2026-12-05T13:00') and shown exactly like that,
// with no time zone math, so it reads the same for everyone.
export function formatWhen(startsAt) {
  const d = new Date(`${startsAt}:00Z`);
  if (isNaN(d)) return startsAt;
  return d.toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'full', timeStyle: 'short' });
}

/** Black or white, whichever is readable on the given background color. */
function inkOn(hexColor) {
  const n = parseInt(hexColor.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? '#111111' : '#ffffff';
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function b64(bytes, wrap = true) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const out = btoa(bin);
  return wrap ? out.replace(/.{76}/g, '$&\r\n') : out;
}
const b64text = (s, wrap) => b64(enc.encode(s), wrap);
const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ').trim();
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64text(s, false)}?=`);
const quoted = (s) => (/^[\x20-\x7e]*$/.test(s) ? `"${s.replace(/["\\]/g, '')}"` : header(s));

const shell = (accent, kicker, title, body) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;border:1px solid #e2e2e2;border-radius:14px;overflow:hidden">
<div style="background:${accent};color:${inkOn(accent)};padding:22px 20px;text-align:center">
<div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;opacity:.85">${kicker}</div>
<div style="font-size:22px;font-weight:bold;margin-top:6px">${title}</div></div>
<div style="padding:22px 20px;text-align:center;color:#222222">${body}</div></div>`;

/** Emails the QR ticket to one attendee. Throws if sending fails. */
export async function sendTicket(cfg, origin, a, e) {
  const png = await qrPng(a.ticket_id);
  const when = formatWhen(e.starts_at);
  const link = `${origin}/ticket?t=${a.ticket_id}`;

  const text = `Hi ${a.full_name},\n\nYou're registered for ${e.title}.\n` +
    `When: ${when}\nWhere: ${e.venue}\nTicket ID: ${a.ticket_id}\n\n` +
    `Show the attached QR code at the entrance.\nView your ticket online: ${link}\n`;

  const html = shell(e.accent, 'Event Ticket', esc(e.title), `
<p style="margin:0 0 14px">Hi <b>${esc(a.full_name)}</b>, you're registered! Show this QR code at the entrance.</p>
<img src="cid:qr" width="230" height="230" alt="QR ticket ${a.ticket_id}" style="display:block;margin:0 auto">
<p style="font-family:Consolas,Menlo,monospace;font-size:20px;letter-spacing:2px;margin:10px 0 16px"><b>${a.ticket_id}</b></p>
<table role="presentation" style="margin:0 auto;text-align:left;font-size:14px;line-height:1.6">
<tr><td style="color:#777;padding-right:12px">When</td><td>${esc(when)}</td></tr>
<tr><td style="color:#777;padding-right:12px">Where</td><td>${esc(e.venue)}</td></tr>
<tr><td style="color:#777;padding-right:12px">Organization</td><td>${esc(a.organization)}</td></tr></table>
<p style="margin:18px 0 0"><a href="${link}" style="color:#1a56a8">View your ticket online</a></p>
<p style="color:#888;font-size:12px;margin:14px 0 0">Can't see the QR code? It is also attached to this email.${e.organizer ? `<br>Organized by ${esc(e.organizer)}.` : ''}</p>`);

  await sendEmail(cfg, {
    to: a.email, fromName: e.organizer || e.title, subject: `Your ticket: ${e.title} (${a.ticket_id})`,
    text, html, image: { bytes: png, name: `${a.ticket_id}.png` },
  });
}

/** Sends a test message to the organizer's own address. Throws with the reason if it fails. */
export async function sendTest(cfg, e) {
  const to = cfg.from || cfg.user;
  const text = `It works! Tickets for "${e.title}" will be sent from this address.\n`;
  const html = shell(e.accent, 'Email test', 'It works!',
    `<p style="margin:0">Tickets for <b>${esc(e.title)}</b> will be sent from this address.</p>`);
  await sendEmail(cfg, { to, fromName: e.organizer || e.title, subject: 'Email test: it works', text, html });
}

async function sendEmail(cfg, { to, fromName, subject, text, html, image }) {
  const from = cfg.from || cfg.user;
  const id = crypto.randomUUID();
  const rel = `rel_${id}`, alt = `alt_${id}`;
  const body = [
    `--${alt}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64text(text),
    `--${alt}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64text(html),
    `--${alt}--`,
  ];
  const message = [
    `From: ${quoted(oneLine(fromName))} <${from}>`,
    `To: <${to}>`,
    `Subject: ${header(oneLine(subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id}@${from.split('@')[1] || 'localhost'}>`,
    'MIME-Version: 1.0',
    ...(image ? [
      `Content-Type: multipart/related; boundary="${rel}"`,
      '',
      `--${rel}`,
      `Content-Type: multipart/alternative; boundary="${alt}"`,
      '',
      ...body,
      `--${rel}`,
      `Content-Type: image/png; name="${image.name}"`,
      'Content-Transfer-Encoding: base64',
      'Content-ID: <qr>',
      `Content-Disposition: inline; filename="${image.name}"`,
      '',
      b64(image.bytes),
      `--${rel}--`,
    ] : [
      `Content-Type: multipart/alternative; boundary="${alt}"`,
      '',
      ...body,
    ]),
    '',
  ].join('\r\n');
  await smtpSend(cfg, from, to, message);
}

/** Minimal SMTP client: connect, log in, send one message. */
async function smtpSend(cfg, from, to, message) {
  const hostname = cfg.host || 'smtp.gmail.com';
  const port = Number(cfg.port || 465);
  const mode = port === 465 ? 'on' : port === 587 ? 'starttls' : 'off';   // 'off' is for local tests only
  const password = String(cfg.password).replace(/\s+/g, '');         // Gmail shows app passwords with spaces

  let socket = connect({ hostname, port }, { secureTransport: mode, allowHalfOpen: false });
  let reader, writer, buf = '';
  const attach = (s) => { reader = s.readable.getReader(); writer = s.writable.getWriter(); };

  const reply = async () => {
    let text = '';
    for (;;) {
      let i;
      while ((i = buf.indexOf('\n')) < 0) {
        const { value, done } = await reader.read();
        if (done) throw new Error('SMTP connection closed early');
        buf += dec.decode(value, { stream: true });
      }
      const line = buf.slice(0, i + 1);
      buf = buf.slice(i + 1);
      text += line;
      if (line[3] !== '-') return { code: parseInt(line, 10), text: text.trim() };   // "250-" = more lines
    }
  };
  const cmd = async (line, ok, label) => {
    if (line !== null) await writer.write(enc.encode(line + '\r\n'));
    const r = await reply();
    if (!ok.includes(r.code)) throw new Error(`${label} failed (${r.text.slice(0, 160)})`);
  };

  const run = async () => {
    attach(socket);
    await cmd(null, [220], 'Connect');
    await cmd('EHLO seminar-registration', [250], 'EHLO');
    if (mode === 'starttls') {
      await cmd('STARTTLS', [220], 'STARTTLS');
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      attach(socket);
      buf = '';
      await cmd('EHLO seminar-registration', [250], 'EHLO');
    }
    await cmd('AUTH PLAIN ' + b64text(`\0${cfg.user}\0${password}`, false), [235], 'Email login');
    await cmd(`MAIL FROM:<${from}>`, [250], 'Sender');
    await cmd(`RCPT TO:<${to}>`, [250, 251], 'Recipient');
    await cmd('DATA', [354], 'DATA');
    await cmd(message.replace(/^\./gm, '..') + '\r\n.', [250], 'Send');
    writer.write(enc.encode('QUIT\r\n')).catch(() => {});
  };

  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Email server timed out')), 20000); });
  try {
    await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
    try { await socket.close(); } catch { /* already closed */ }
  }
}
