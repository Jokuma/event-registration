// Event Registration API (Cloudflare Worker + D1). One site = one event.
// Pages (HTML/CSS/JS) are static files in /public and are served by Cloudflare
// without running this code at all. This Worker only handles /api/* and /qr/*.
import { SCHEMA } from './schema.js';
import { qrPng } from './qr.js';
import { sendTicket, sendTest, mailConfig } from './mail.js';
import { checkPassword, hashPassword, isAdmin, makeSession, randomId } from './auth.js';

const TICKET = 'TKT-[2-9A-HJ-NP-Z]{10}';
const TICKET_RE = new RegExp(TICKET);
const SCAN_RE = /^[2-9A-HJ-NP-Z]{24}$/;
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const MIN_PASSWORD = 8;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const fail = (status, error, extra) => json({ error, ...extra }, status);
const now = () => Math.floor(Date.now() / 1000);
const png = (bytes, cache) => new Response(bytes, { headers: { 'Content-Type': 'image/png', 'Cache-Control': cache } });
const setting = (env, key) => env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key);
const saveSetting = (env, key, value) => env.DB.prepare(
  'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2').bind(key, value);

export default {
  async fetch(request, env, ctx) {
    let bodyPromise;
    const c = {
      request, env, ctx,
      url: new URL(request.url),
      body: () => (bodyPromise ??= request.json().catch(() => ({}))),
    };
    try {
      return await route(c);
    } catch (e) {
      // First run ever: tables don't exist yet. Create them and try once more.
      if (/no such table/i.test(String(e && e.message))) {
        await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
        try { return await route(c); } catch (e2) { e = e2; }
      }
      console.error(e);
      return fail(500, 'Something went wrong. Please try again.');
    }
  },
};

// ------------------------------------------------------------------ ROUTER

async function route(c) {
  const { request, env, url } = c;
  const path = url.pathname;
  const method = request.method;
  let m;

  if (method === 'GET' && (m = path.match(new RegExp(`^/qr/(${TICKET})\\.png$`)))) {
    return png(await qrPng(m[1]), 'public, max-age=31536000, immutable');
  }
  // QR code of the registration page (for posters and slides)
  if (method === 'GET' && path === '/qr/register.png') return png(await qrPng(`${url.origin}/`, 12), 'public, max-age=86400');
  if (!path.startsWith('/api/')) {
    const page = await env.ASSETS.fetch(new URL('/404.html', url));
    return new Response(page.body, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  // ---- public
  if (method === 'GET' && path === '/api/event') return getEvent(c);
  if (method === 'POST' && path === '/api/register') return register(c);
  if (method === 'GET' && (m = path.match(new RegExp(`^/api/ticket/(${TICKET})$`)))) return getTicket(c, m[1]);

  // ---- first-run setup and login
  if (method === 'GET' && path === '/api/setup') return setupStatus(c);
  if (method === 'POST' && path === '/api/setup') return setup(c);
  if (method === 'POST' && path === '/api/login') return login(c);

  // ---- scanner devices (the secret is in the scanner link)
  if (path.startsWith('/api/scan/')) {
    const token = request.headers.get('X-Scan-Token') || '';
    if (!SCAN_RE.test(token)) return fail(401, 'This scanner link is not valid. Ask the organizer for a new one.');
    if (method === 'GET' && path === '/api/scan/event') return scanEvent(c, token);
    if (method === 'POST' && path === '/api/scan/checkin') return scanCheckIn(c, token);
  }

  // ---- organizer
  if (path.startsWith('/api/admin/')) {
    if (!(await isAdmin(request, env))) return fail(401, 'Please log in again.');
    const action = path.slice('/api/admin/'.length);
    if (method === 'GET' && action === 'overview') return overview(c);
    if (method === 'PATCH' && action === 'event') return updateEvent(c);
    if (method === 'POST' && action === 'scan-link') return setScanLink(c);
    if (method === 'POST' && action === 'attendees') return addWalkIn(c);
    if (method === 'POST' && action === 'send-unsent') return sendUnsent(c);
    if (method === 'GET' && action === 'export.csv') return exportCsv(c);
    if (method === 'PUT' && action === 'mail') return saveMail(c);
    if (method === 'DELETE' && action === 'mail') return removeMail(c);
    if (method === 'POST' && action === 'mail/test') return testMail(c);
    if (method === 'POST' && action === 'password') return changePassword(c);
    if (method === 'POST' && action === 'new-event') return newEvent(c);
    if ((m = action.match(new RegExp(`^attendees/(${TICKET})(/resend|/checkin)?$`)))) {
      if (method === 'POST' && m[2] === '/resend') return resend(c, m[1]);
      if (method === 'POST' && m[2] === '/checkin') return setCheckIn(c, m[1]);
      if (method === 'DELETE' && !m[2]) return deleteAttendee(c, m[1]);
    }
  }
  return fail(404, 'Not found.');
}

// ------------------------------------------------------------------ PUBLIC

const COUNT_ALL = '(SELECT COUNT(*) FROM attendees)';
const COUNT_IN = '(SELECT COUNT(*) FROM attendees WHERE checked_in = 1)';
const EVENT_PUBLIC = `title, starts_at, venue, description, organizer, accent, capacity, is_open, ${COUNT_ALL} AS registered`;

async function getEvent({ env }) {
  const event = await env.DB.prepare(`SELECT ${EVENT_PUBLIC} FROM event WHERE id = 1`).first();
  return json({ event });                                         // null = the site is not set up yet
}

function validateAttendee(b) {
  const d = {
    full_name: String(b.full_name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    email: String(b.email ?? '').trim().toLowerCase().slice(0, 200),
    organization: String(b.organization ?? '').replace(/\s+/g, ' ').trim().slice(0, 150),
    contact_no: String(b.contact_no ?? '').replace(/[\s().-]/g, '').slice(0, 20),
  };
  const errors = {};
  if (d.full_name.length < 2) errors.full_name = 'Please enter your full name.';
  if (!EMAIL_RE.test(d.email)) errors.email = 'Please enter a valid email address.';
  if (!d.organization) errors.organization = 'Please enter your organization.';
  if (!/^\+?\d{7,15}$/.test(d.contact_no)) errors.contact_no = 'Please enter a valid contact number.';
  return { d, errors };
}

const isDuplicate = (e) => /UNIQUE constraint failed: attendees\.email/i.test(String(e.message));

// Steps 1-3: save the registration, then make the QR and email it.
async function register(c) {
  const { env, ctx, url } = c;
  const b = await c.body();
  if (b.website) return json({ ticket_id: randomId(10, 'TKT-') });  // bot trap: pretend it worked, save nothing
  const { d, errors } = validateAttendee(b);
  if (Object.keys(errors).length) return fail(400, 'Please check the form.', { fields: errors });

  const ticketId = randomId(10, 'TKT-');                            // 32^10 = about 10^15 combinations
  let inserted, ev, mail;
  try {
    // One round trip. The INSERT is one atomic statement: the row only goes in if the event
    // is open and still has a free slot, so two people can't both take the last seat.
    [inserted, ev, mail] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO attendees (ticket_id, full_name, email, organization, contact_no, registered_at, email_status)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6,
                CASE WHEN ?7 = 1 OR EXISTS (SELECT 1 FROM settings WHERE key = 'mail') THEN 'pending' ELSE 'off' END
         FROM event e
         WHERE e.id = 1 AND e.is_open = 1 AND (e.capacity IS NULL OR ${COUNT_ALL} < e.capacity)
         RETURNING email_status`,
      ).bind(ticketId, d.full_name, d.email, d.organization, d.contact_no, now(), env.SMTP_USER && env.SMTP_PASSWORD ? 1 : 0),
      env.DB.prepare('SELECT * FROM event WHERE id = 1'),
      setting(env, 'mail'),
    ]);
  } catch (e) {
    if (isDuplicate(e)) return fail(409, 'This email is already registered.', { fields: { email: 'Already registered.' } });
    throw e;
  }
  const event = ev.results[0];
  if (!inserted.results.length) {
    if (!event) return fail(503, 'This event site is not set up yet.');
    return fail(409, event.is_open ? 'Sorry, this event is already full.' : 'Registration is closed.');
  }

  // The email is sent AFTER the response, so the person sees their ticket right away.
  const cfg = mailConfig(env, mail.results[0]?.value);
  if (cfg) ctx.waitUntil(deliver(env, cfg, url.origin, { ticket_id: ticketId, ...d }, event));
  return json({ ticket_id: ticketId }, 201);
}

async function deliver(env, cfg, origin, attendee, event) {
  let status = 'sent', error = null;
  try {
    await sendTicket(cfg, origin, attendee, event);
  } catch (e) {
    status = 'failed';
    error = String(e.message || e).slice(0, 300);
    console.error('email failed', attendee.ticket_id, error);
  }
  await env.DB.prepare('UPDATE attendees SET email_status = ?, email_error = ? WHERE ticket_id = ?')
    .bind(status, error, attendee.ticket_id).run();
  return status === 'sent';
}

async function getTicket({ env }, ticketId) {
  const t = await env.DB.prepare(
    `SELECT a.ticket_id, a.full_name, a.organization, a.email, a.email_status, a.checked_in,
            e.title, e.starts_at, e.venue, e.organizer, e.accent
     FROM attendees a JOIN event e ON e.id = 1 WHERE a.ticket_id = ?`).bind(ticketId).first();
  if (!t) return fail(404, 'Ticket not found.');
  t.email = t.email.replace(/^(.).*(@.*)$/, '$1•••$2');           // don't show the full email publicly
  return json({ ticket: t });
}

// ------------------------------------------------------------------ SETUP + LOGIN

function validateEvent(b, partial = false) {
  const out = {};
  const has = (k) => b[k] !== undefined;
  if (!partial || has('title')) {
    out.title = String(b.title ?? '').trim().slice(0, 120);
    if (!out.title) return { error: 'Please enter the event name.' };
  }
  if (!partial || has('starts_at')) {
    out.starts_at = String(b.starts_at ?? '').slice(0, 16);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(out.starts_at)) return { error: 'Please pick a date and time.' };
  }
  if (!partial || has('venue')) {
    out.venue = String(b.venue ?? '').trim().slice(0, 160);
    if (!out.venue) return { error: 'Please enter the venue.' };
  }
  if (has('description')) out.description = String(b.description ?? '').trim().slice(0, 500);
  if (has('organizer')) out.organizer = String(b.organizer ?? '').trim().slice(0, 80);
  if (has('accent')) {
    out.accent = String(b.accent ?? '').toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(out.accent)) return { error: 'Please pick a valid color.' };
  }
  if (has('capacity')) {
    const n = b.capacity === null || b.capacity === '' ? null : Number(b.capacity);
    if (n !== null && !(Number.isInteger(n) && n > 0)) return { error: 'Capacity must be a whole number above 0.' };
    out.capacity = n;
  }
  if (has('is_open')) out.is_open = b.is_open ? 1 : 0;
  return { values: out };
}

async function setupStatus({ env }) {
  const admin = await setting(env, 'admin').first();
  return json({ needs_setup: !admin });
}

// Runs once, in the browser, right after deploying: the first person to open /admin
// chooses the admin password and enters the event details. After that it is locked.
async function setup(c) {
  const { env } = c;
  const b = await c.body();
  const password = String(b.password ?? '');
  if (password.length < MIN_PASSWORD) return fail(400, `Use a password with at least ${MIN_PASSWORD} characters.`);
  const { values, error } = validateEvent(b.event || {});
  if (error) return fail(400, error);

  // INSERT OR IGNORE: if an admin already exists, nothing changes and setup is refused.
  const claimed = await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('admin', ?)")
    .bind(JSON.stringify(await hashPassword(password))).run();
  if (!claimed.meta.changes) return fail(409, 'This site is already set up. Please log in.');
  await env.DB.prepare(
    `INSERT OR REPLACE INTO event (id, title, starts_at, venue, description, organizer, accent, capacity, created_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(values.title, values.starts_at, values.venue, values.description ?? '', values.organizer ?? '',
    values.accent ?? '#1f4e79', values.capacity ?? null, now()).run();
  return json({ token: await makeSession(env) }, 201);
}

const MAX_TRIES = 5, LOCK_SECONDS = 60;

async function login(c) {
  const { env } = c;
  const { password } = await c.body();
  const [adminRow, lockRow] = await env.DB.batch([setting(env, 'admin'), setting(env, 'login_lock')]);
  const admin = adminRow.results[0];
  if (!admin) return fail(409, 'This site is not set up yet.', { needs_setup: true });
  const lock = lockRow.results[0] ? JSON.parse(lockRow.results[0].value) : { fails: 0, until: 0 };
  if (lock.until > now()) return fail(429, 'Too many wrong tries. Please wait a minute and try again.');

  if (!password || !(await checkPassword(String(password), JSON.parse(admin.value)))) {
    const fails = lock.fails + 1;                                  // slow down password guessing
    await saveSetting(env, 'login_lock', JSON.stringify(
      fails >= MAX_TRIES ? { fails: 0, until: now() + LOCK_SECONDS } : { fails, until: 0 })).run();
    return fail(401, 'Wrong password.');
  }
  if (lock.fails) await saveSetting(env, 'login_lock', '{"fails":0,"until":0}').run();
  return json({ token: await makeSession(env) });
}

async function changePassword(c) {
  const { env } = c;
  const b = await c.body();
  const next = String(b.new_password ?? '');
  if (next.length < MIN_PASSWORD) return fail(400, `Use a password with at least ${MIN_PASSWORD} characters.`);
  const admin = await setting(env, 'admin').first();
  if (!(await checkPassword(String(b.current_password ?? ''), JSON.parse(admin.value)))) return fail(401, 'Current password is wrong.');
  await saveSetting(env, 'admin', JSON.stringify(await hashPassword(next))).run();
  return json({ ok: true });
}

// ------------------------------------------------------------------ SCANNER (step 4)

const NO_SCAN = [401, 'This scanner link was turned off. Ask the organizer for a new one.'];

async function scanEvent({ env }, token) {
  const ev = await env.DB.prepare(
    `SELECT title, starts_at, venue, accent, ${COUNT_ALL} AS registered, ${COUNT_IN} AS checked_in
     FROM event WHERE id = 1 AND scan_token = ?`).bind(token).first();
  return ev ? json({ event: ev }) : fail(...NO_SCAN);
}

async function scanCheckIn(c, token) {
  const { env } = c;
  const found = String((await c.body()).ticket_id ?? '').toUpperCase().match(TICKET_RE);

  // One round trip: check the ticket in (only if the link is valid and the ticket is not in yet)
  // and read the live counts. "AND checked_in = 0" lets only one scanner win.
  const [upd, evq] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE attendees SET checked_in = 1, checkin_time = ?1
       WHERE ticket_id = ?2 AND checked_in = 0 AND EXISTS (SELECT 1 FROM event WHERE id = 1 AND scan_token = ?3)
       RETURNING full_name, organization`).bind(now(), found ? found[0] : '', token),
    env.DB.prepare(`SELECT ${COUNT_ALL} AS registered, ${COUNT_IN} AS checked_in FROM event WHERE id = 1 AND scan_token = ?`).bind(token),
  ]);
  const stats = evq.results[0];
  if (!stats) return fail(...NO_SCAN);
  if (!found) return json({ status: 'invalid', message: 'This is not a ticket QR code.', stats });
  const base = { ticket_id: found[0], stats };
  if (upd.results.length) return json({ status: 'ok', message: 'Checked in!', ...upd.results[0], ...base });

  // Not updated: find out why (only runs for the rare non-success case).
  const row = await env.DB.prepare('SELECT full_name, organization, checkin_time FROM attendees WHERE ticket_id = ?')
    .bind(found[0]).first();
  if (!row) return json({ status: 'invalid', message: 'Ticket not found.', ...base });
  return json({ status: 'already', message: 'Already checked in.', ...row, ...base });
}

// ------------------------------------------------------------------ ORGANIZER

const mailStatus = (cfg) => (cfg ? { ready: true, user: cfg.user, source: cfg.source } : { ready: false });

// Everything the dashboard needs, in one round trip.
async function overview({ env }) {
  const [ev, rows, mail] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM event WHERE id = 1'),
    env.DB.prepare(
      `SELECT ticket_id, full_name, email, organization, contact_no, registered_at, source,
              email_status, email_error, checked_in, checkin_time
       FROM attendees ORDER BY registered_at DESC`),
    setting(env, 'mail'),
  ]);
  return json({ event: ev.results[0] ?? null, attendees: rows.results, mail: mailStatus(mailConfig(env, mail.results[0]?.value)) });
}

async function updateEvent(c) {
  const { values, error } = validateEvent(await c.body(), true);
  if (error) return fail(400, error);
  const keys = Object.keys(values);                                // keys come from a fixed list above, never from the user
  if (!keys.length) return fail(400, 'Nothing to change.');
  await c.env.DB.prepare(`UPDATE event SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = 1`)
    .bind(...keys.map((k) => values[k])).run();
  return json({ ok: true });
}

// Turns the scanner link on (with a fresh secret) or off. Turning it off, or on again,
// makes every old link stop working at once.
async function setScanLink(c) {
  const { enabled } = await c.body();
  const token = enabled ? randomId(24) : null;
  await c.env.DB.prepare('UPDATE event SET scan_token = ? WHERE id = 1').bind(token).run();
  return json({ scan_token: token });
}

// The organizer adds someone by hand (a walk-in). Skips the "closed" and "full" rules.
async function addWalkIn(c) {
  const { env, ctx, url } = c;
  const b = await c.body();
  const { d, errors } = validateAttendee(b);
  if (Object.keys(errors).length) return fail(400, Object.values(errors)[0], { fields: errors });
  const [ev, mail] = await env.DB.batch([env.DB.prepare('SELECT * FROM event WHERE id = 1'), setting(env, 'mail')]);
  const cfg = b.send_email ? mailConfig(env, mail.results[0]?.value) : null;
  const ticketId = randomId(10, 'TKT-');
  const checkedIn = b.checked_in ? 1 : 0;
  const t = now();
  try {
    await env.DB.prepare(
      `INSERT INTO attendees (ticket_id, full_name, email, organization, contact_no, registered_at,
                              source, email_status, checked_in, checkin_time)
       VALUES (?, ?, ?, ?, ?, ?, 'walkin', ?, ?, ?)`,
    ).bind(ticketId, d.full_name, d.email, d.organization, d.contact_no, t, cfg ? 'pending' : 'off', checkedIn, checkedIn ? t : null).run();
  } catch (e) {
    if (isDuplicate(e)) return fail(409, 'This email is already registered.');
    throw e;
  }
  if (cfg) ctx.waitUntil(deliver(env, cfg, url.origin, { ticket_id: ticketId, ...d }, ev.results[0]));
  return json({ ticket_id: ticketId }, 201);
}

async function exportCsv({ env, url }) {
  const [ev, rows] = await env.DB.batch([
    env.DB.prepare('SELECT title FROM event WHERE id = 1'),
    env.DB.prepare('SELECT * FROM attendees ORDER BY registered_at'),
  ]);
  // The dashboard sends the organizer's time zone so the times in the file match their clock.
  let timeZone = url.searchParams.get('tz') || 'UTC';
  try { new Date().toLocaleString('sv-SE', { timeZone }); } catch { timeZone = 'UTC'; }
  const when = (sec) => (sec ? new Date(sec * 1000).toLocaleString('sv-SE', { timeZone }) : '');
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t]/.test(s)) s = "'" + s;                         // stop spreadsheet formula tricks
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [['Ticket ID', 'Full Name', 'Email', 'Organization', 'Contact No', `Registered At (${timeZone})`, 'Source',
    'Email Status', 'Checked In', 'Check-in Time'].map(cell).join(',')];
  for (const r of rows.results) {
    lines.push([r.ticket_id, r.full_name, r.email, r.organization, `\t${r.contact_no}`, when(r.registered_at),
      r.source === 'walkin' ? 'Walk-in' : 'Online', r.email_status, r.checked_in ? 'Yes' : 'No', when(r.checkin_time)]
      .map((v, i) => (i === 4 ? `"${v}"` : cell(v))).join(','));   // tab keeps the leading 0 of phone numbers in Excel
  }
  const name = (ev.results[0]?.title || 'event').replace(/[^a-z0-9]+/gi, '_').slice(0, 50) || 'event';
  return new Response('﻿' + lines.join('\r\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}_attendees.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

const NO_MAIL = [503, 'Email is not connected yet. Connect it in the Email section first.'];

async function resend({ env, url }, ticketId) {
  const [a, ev, mail] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM attendees WHERE ticket_id = ?').bind(ticketId),
    env.DB.prepare('SELECT * FROM event WHERE id = 1'), setting(env, 'mail'),
  ]);
  const cfg = mailConfig(env, mail.results[0]?.value);
  if (!cfg) return fail(...NO_MAIL);
  if (!a.results.length) return fail(404, 'Ticket not found.');
  return json({ sent: await deliver(env, cfg, url.origin, a.results[0], ev.results[0]) });
}

// Sends a few unsent emails per call. The dashboard keeps calling it until "next" is null.
// Small batches keep every request far below Cloudflare's free limits.
async function sendUnsent(c) {
  const { env, url } = c;
  const { after = '' } = await c.body();
  const BATCH = 4;
  const [rows, ev, mail] = await env.DB.batch([
    env.DB.prepare(
      `SELECT * FROM attendees WHERE ticket_id > ?1
         AND (email_status IN ('failed', 'off') OR (email_status = 'pending' AND registered_at < ?2))
       ORDER BY ticket_id LIMIT ${BATCH + 1}`).bind(String(after), now() - 120),
    env.DB.prepare('SELECT * FROM event WHERE id = 1'), setting(env, 'mail'),
  ]);
  const cfg = mailConfig(env, mail.results[0]?.value);
  if (!cfg) return fail(...NO_MAIL);
  const batch = rows.results.slice(0, BATCH);
  const done = await Promise.all(batch.map((a) => deliver(env, cfg, url.origin, a, ev.results[0])));
  const sent = done.filter(Boolean).length;
  return json({
    sent, failed: batch.length - sent,
    next: rows.results.length > BATCH ? batch[batch.length - 1].ticket_id : null,
  });
}

async function setCheckIn(c, ticketId) {
  const { checked_in } = await c.body();
  const res = await c.env.DB.prepare(
    'UPDATE attendees SET checked_in = ?1, checkin_time = CASE WHEN ?1 = 1 THEN ?2 ELSE NULL END WHERE ticket_id = ?3',
  ).bind(checked_in ? 1 : 0, now(), ticketId).run();
  return res.meta.changes ? json({ ok: true }) : fail(404, 'Ticket not found.');
}

async function deleteAttendee({ env }, ticketId) {
  const res = await env.DB.prepare('DELETE FROM attendees WHERE ticket_id = ?').bind(ticketId).run();
  return res.meta.changes ? json({ ok: true }) : fail(404, 'Ticket not found.');
}

// ------------------------------------------------------------------ ORGANIZER: EMAIL

// The organizer connects their own Gmail from the dashboard. It is saved only after a
// real test message goes through, so a typo never gets stored.
async function saveMail(c) {
  const { env } = c;
  if (env.SMTP_USER && env.SMTP_PASSWORD) return fail(409, 'Email is set through Cloudflare secrets on this site, so it cannot be changed here.');
  const b = await c.body();
  const cfg = {
    user: String(b.user ?? '').trim().toLowerCase(),
    password: String(b.password ?? '').replace(/\s+/g, ''),
  };
  if (b.host) { cfg.host = String(b.host).trim().slice(0, 100); cfg.port = Number(b.port) || 587; }
  if (b.from) cfg.from = String(b.from).trim().toLowerCase();
  if (!EMAIL_RE.test(cfg.user) && !cfg.host) return fail(400, 'Please enter your full Gmail address.');
  if (cfg.from && !EMAIL_RE.test(cfg.from)) return fail(400, 'The "from" address is not valid.');
  if (cfg.password.length < 8) return fail(400, 'Please paste the 16-letter app password.');

  const ev = await env.DB.prepare('SELECT * FROM event WHERE id = 1').first();
  try {
    await sendTest(cfg, ev);
  } catch (e) {
    const reason = String(e.message || e);
    const hint = /login failed/i.test(reason)
      ? 'Gmail did not accept that address and app password. Use an app password, not your normal Gmail password.'
      : 'We could not reach the email server.';
    return fail(400, hint, { detail: reason.slice(0, 200) });
  }
  await saveSetting(env, 'mail', JSON.stringify(cfg)).run();
  return json({ ok: true, user: cfg.user });
}

async function removeMail({ env }) {
  await env.DB.prepare("DELETE FROM settings WHERE key = 'mail'").run();
  return json({ ok: true });
}

async function testMail({ env }) {
  const [ev, mail] = await env.DB.batch([env.DB.prepare('SELECT * FROM event WHERE id = 1'), setting(env, 'mail')]);
  const cfg = mailConfig(env, mail.results[0]?.value);
  if (!cfg) return fail(...NO_MAIL);
  try {
    await sendTest(cfg, ev.results[0]);
  } catch (e) {
    return fail(502, 'The test email failed.', { detail: String(e.message || e).slice(0, 200) });
  }
  return json({ ok: true, to: cfg.from || cfg.user });
}

// ------------------------------------------------------------------ ORGANIZER: NEXT EVENT

// Reuse the same site for another event: clears all attendees and turns the scanner link off.
// The dashboard downloads the CSV first and asks the organizer to type DELETE.
async function newEvent(c) {
  const { env } = c;
  const b = await c.body();
  if (b.confirm !== 'DELETE') return fail(400, 'Type DELETE to confirm.');
  const { values, error } = validateEvent(b.event || {});
  if (error) return fail(400, error);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM attendees'),
    env.DB.prepare(
      `UPDATE event SET title = ?, starts_at = ?, venue = ?, description = ?, capacity = ?,
                        is_open = 1, scan_token = NULL, created_at = ? WHERE id = 1`,
    ).bind(values.title, values.starts_at, values.venue, values.description ?? '', values.capacity ?? null, now()),
  ]);
  return json({ ok: true });
}
