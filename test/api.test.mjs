// End-to-end API tests. Run with:  npm test
// Starts the app locally (with a throwaway database) and a fake email server,
// then walks through setup, registration, email, check-in and the organizer tools.
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8791, SMTP_PORT = 2526;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- fake SMTP server: accepts everything, remembers the messages
const mails = [];
let failLogins = 0;
const smtp = net.createServer((s) => {
  let inData = false, buf = '', msg = '';
  s.write('220 fake\r\n');
  s.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (inData) {
        if (line === '.') { inData = false; mails.push(msg); msg = ''; s.write('250 ok\r\n'); } else msg += line + '\n';
      } else if (line.startsWith('EHLO')) s.write('250-fake\r\n250 OK\r\n');
      else if (line.startsWith('AUTH')) {
        if (failLogins > 0) { failLogins--; s.write('535 bad credentials\r\n'); } else s.write('235 ok\r\n');
      } else if (line.startsWith('DATA')) { inData = true; s.write('354 go\r\n'); }
      else if (line.startsWith('QUIT')) { s.write('221 bye\r\n'); s.end(); }
      else s.write('250 ok\r\n');
    }
  });
  s.on('error', () => {});
}).listen(SMTP_PORT);

// ---- start the app
try {
  await fetch(BASE + '/api/setup');
  console.error(`Port ${PORT} is already in use. Stop whatever is running there and try again.`);
  process.exit(1);
} catch { /* good: nothing is running there */ }

const dbDir = mkdtempSync(join(tmpdir(), 'event-reg-test-'));
const windows = process.platform === 'win32';
const app = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', dbDir],
  { stdio: 'ignore', shell: windows, detached: !windows });
function stop(code) {
  // Stop the dev server AND the processes it started, so nothing is left running.
  try {
    if (windows) spawnSync('taskkill', ['/pid', String(app.pid), '/T', '/F']);
    else process.kill(-app.pid, 'SIGKILL');
  } catch { /* already stopped */ }
  smtp.close();
  try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(code);
}
for (let i = 0; ; i++) {
  try { if ((await fetch(BASE + '/api/setup')).ok) break; } catch { /* not up yet */ }
  if (i > 120) { console.error('The app did not start.'); stop(1); }
  await sleep(500);
}

// ---- helpers
let failed = 0, passed = 0;
const ok = (name, cond, extra = '') => { cond ? passed++ : failed++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const j = async (method, path, body, headers = {}) => {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, ...(await r.json().catch(() => ({}))) };
};
const EVENT = { title: 'Test Seminar: Año Nuevo', starts_at: '2026-12-05T13:00', venue: 'Main Hall', capacity: 3, organizer: 'Test Org', accent: '#0b6e4f' };
const person = (n, extra = {}) => ({ full_name: 'Person ' + n, email: `p${n}@example.com`, organization: 'Org', contact_no: '0917 123 4567', ...extra });

try {
  // ---- before setup
  ok('fresh site needs setup', (await j('GET', '/api/setup')).needs_setup === true);
  ok('no event yet', (await j('GET', '/api/event')).event === null);
  ok('cannot register before setup', (await j('POST', '/api/register', person(0))).s === 503);
  ok('cannot log in before setup', (await j('POST', '/api/login', { password: 'whatever1' })).s === 409);

  // ---- first-run setup
  ok('setup rejects a short password', (await j('POST', '/api/setup', { password: 'short', event: EVENT })).s === 400);
  ok('setup rejects a bad event', (await j('POST', '/api/setup', { password: 'long-enough-1', event: { title: '' } })).s === 400);
  ok('still needs setup after bad tries', (await j('GET', '/api/setup')).needs_setup === true);
  const first = await j('POST', '/api/setup', { password: 'correct-horse-1', event: EVENT });
  ok('setup works', first.s === 201 && !!first.token);
  ok('setup cannot be run twice', (await j('POST', '/api/setup', { password: 'attacker-pass-1', event: EVENT })).s === 409);
  ok('setup is now closed', (await j('GET', '/api/setup')).needs_setup === false);
  const ev = (await j('GET', '/api/event')).event;
  ok('public event details', ev.title === EVENT.title && ev.accent === '#0b6e4f' && ev.organizer === 'Test Org' && ev.registered === 0 && !('scan_token' in ev));

  // ---- login
  ok('admin API needs login', (await j('GET', '/api/admin/overview')).s === 401);
  ok('wrong password', (await j('POST', '/api/login', { password: 'nope-nope-1' })).s === 401);
  const { token } = await j('POST', '/api/login', { password: 'correct-horse-1' });
  const A = { Authorization: 'Bearer ' + token };
  ok('login works', (await j('GET', '/api/admin/overview', null, A)).s === 200);
  ok('forged token rejected', (await j('GET', '/api/admin/overview', null, { Authorization: `Bearer ${Date.now() + 1e6}.abc` })).s === 401);

  // ---- register with email NOT connected yet
  const r0 = await j('POST', '/api/register', person(1));
  ok('register without email connected', r0.s === 201 && /^TKT-/.test(r0.ticket_id));
  ok('ticket says email is off', (await j('GET', '/api/ticket/' + r0.ticket_id)).ticket.email_status === 'off');

  // ---- connect email from the dashboard
  failLogins = 1;
  const bad = await j('PUT', '/api/admin/mail', { user: 'me@example.com', password: 'abcd efgh ijkl mnop', host: '127.0.0.1', port: SMTP_PORT }, A);
  ok('wrong app password is NOT saved', bad.s === 400 && (await j('GET', '/api/admin/overview', null, A)).mail.ready === false, bad.error);
  const good = await j('PUT', '/api/admin/mail', { user: 'me@example.com', password: 'abcd efgh ijkl mnop', host: '127.0.0.1', port: SMTP_PORT }, A);
  ok('email connects after a real test send', good.ok && mails.length === 1 && mails[0].includes('To: <me@example.com>'));
  const ov = await j('GET', '/api/admin/overview', null, A);
  ok('overview shows email connected, never the password', ov.mail.ready && ov.mail.user === 'me@example.com' && !JSON.stringify(ov).includes('abcdefgh'));
  ok('test email button', (await j('POST', '/api/admin/mail/test', null, A)).ok && mails.length === 2);
  const su0 = await j('POST', '/api/admin/send-unsent', {}, A);
  ok('"send unsent" emails the earlier registration', su0.sent === 1 && mails.length === 3);

  // ---- registration rules
  ok('validation', (await j('POST', '/api/register', person(9, { email: 'bad', contact_no: '12' }))).fields?.contact_no);
  ok('email header injection blocked', (await j('POST', '/api/register', person(9, { email: 'a@b.co>\r\nRCPT TO:<x@y.z' }))).s === 400);
  ok('duplicate email blocked', (await j('POST', '/api/register', person(1, { email: 'P1@example.com' }))).s === 409);
  const bot = await j('POST', '/api/register', person(8, { website: 'spam' }));
  ok('bot trap saves nothing', (await j('GET', '/api/ticket/' + bot.ticket_id)).s === 404);
  const race = await Promise.all([2, 3, 4, 5, 6, 7].map((n) => j('POST', '/api/register', person(n))));
  ok('last seats: exactly 2 of 6 get in', race.filter((r) => r.s === 201).length === 2 && race.filter((r) => r.s === 409).length === 4, race.map((r) => r.s).join(','));
  await sleep(1500);
  const tickets = mails.filter((m) => m.includes('Content-ID: <qr>'));
  ok('ticket emails sent with QR inside', tickets.length === 3 && /Subject: =\?UTF-8\?B\?/.test(tickets[0]));
  const t1 = (await j('GET', '/api/ticket/' + r0.ticket_id)).ticket;
  ok('ticket page data, email masked', t1.email === 'p•••@example.com' && t1.email_status === 'sent' && t1.accent === '#0b6e4f');
  const q = await fetch(`${BASE}/qr/${r0.ticket_id}.png`);
  ok('ticket QR image', q.headers.get('content-type') === 'image/png' && /immutable/.test(q.headers.get('cache-control')));
  ok('poster QR image', (await fetch(BASE + '/qr/register.png')).headers.get('content-type') === 'image/png');
  ok('bad QR path is 404', (await fetch(BASE + '/qr/TKT-0000000000.png')).status === 404);

  // ---- scanner link
  ok('scanner needs a link', (await j('GET', '/api/scan/event')).s === 401 && (await j('GET', '/api/scan/event', null, { 'X-Scan-Token': 'A'.repeat(24) })).s === 401);
  const k1 = (await j('POST', '/api/admin/scan-link', { enabled: true }, A)).scan_token;
  const K = { 'X-Scan-Token': k1 };
  ok('scanner link opens the event', (await j('GET', '/api/scan/event', null, K)).event.registered === 3);
  const c1 = await j('POST', '/api/scan/checkin', { ticket_id: ' ' + r0.ticket_id.toLowerCase() + ' ' }, K);
  ok('scan: checked in + live counts', c1.status === 'ok' && c1.full_name === 'Person 1' && c1.stats.checked_in === 1 && c1.stats.registered === 3);
  ok('scan again: already', (await j('POST', '/api/scan/checkin', { ticket_id: r0.ticket_id }, K)).status === 'already');
  ok('unknown and garbage: invalid', (await j('POST', '/api/scan/checkin', { ticket_id: 'TKT-2222222222' }, K)).status === 'invalid' && (await j('POST', '/api/scan/checkin', { ticket_id: 'hello' }, K)).status === 'invalid');
  const t2 = race.find((r) => r.s === 201).ticket_id;
  const five = await Promise.all([1, 2, 3, 4, 5].map(() => j('POST', '/api/scan/checkin', { ticket_id: t2 }, K)));
  ok('5 scanners, same ticket: one wins', five.filter((r) => r.status === 'ok').length === 1 && five.filter((r) => r.status === 'already').length === 4);
  const k2 = (await j('POST', '/api/admin/scan-link', { enabled: true }, A)).scan_token;
  ok('a new link kills the old one', k2 !== k1 && (await j('GET', '/api/scan/event', null, K)).s === 401);
  await j('POST', '/api/admin/scan-link', { enabled: false }, A);
  ok('turning it off kills it', (await j('POST', '/api/scan/checkin', { ticket_id: t2 }, { 'X-Scan-Token': k2 })).s === 401);

  // ---- organizer tools
  ok('edit event', (await j('PATCH', '/api/admin/event', { venue: 'Room 301', accent: '#aa3300', organizer: 'New Org' }, A)).ok && (await j('GET', '/api/event')).event.venue === 'Room 301');
  ok('bad color rejected', (await j('PATCH', '/api/admin/event', { accent: 'red' }, A)).s === 400);
  const walk = await j('POST', '/api/admin/attendees', { ...person(20), checked_in: true, send_email: true }, A);
  ok('walk-in added even though the event is full', walk.s === 201);
  ok('walk-in duplicate blocked', (await j('POST', '/api/admin/attendees', person(20), A)).s === 409);
  await sleep(800);
  const ov2 = await j('GET', '/api/admin/overview', null, A);
  const w = ov2.attendees.find((a) => a.ticket_id === walk.ticket_id);
  ok('walk-in is checked in, labelled, emailed', w.checked_in === 1 && w.source === 'walkin' && w.email_status === 'sent');
  ok('undo check-in', (await j('POST', `/api/admin/attendees/${t2}/checkin`, { checked_in: false }, A)).ok);
  failLogins = 1;
  ok('failed resend is recorded', (await j('POST', `/api/admin/attendees/${t2}/resend`, null, A)).sent === false);
  ok('reason is shown', /Email login failed/.test((await j('GET', '/api/admin/overview', null, A)).attendees.find((a) => a.ticket_id === t2).email_error));
  ok('"send unsent" retries it', (await j('POST', '/api/admin/send-unsent', {}, A)).sent === 1);
  ok('close registration', (await j('PATCH', '/api/admin/event', { is_open: false }, A)).ok && (await j('POST', '/api/register', person(30))).error.includes('closed'));
  const csvRes = await fetch(BASE + '/api/admin/export.csv?tz=Asia/Manila', { headers: A });
  const csvBytes = Buffer.from(await csvRes.arrayBuffer());
  ok('CSV export', csvBytes[0] === 0xef && csvBytes.toString().includes('Walk-in') && csvBytes.toString().includes('(Asia/Manila)') && csvBytes.toString().trim().split('\r\n').length === 5);
  ok('CSV needs login', (await fetch(BASE + '/api/admin/export.csv')).status === 401);
  ok('delete attendee', (await j('DELETE', `/api/admin/attendees/${t2}`, null, A)).ok && (await j('GET', '/api/ticket/' + t2)).s === 404);

  // ---- password + lockout
  ok('change password needs the current one', (await j('POST', '/api/admin/password', { current_password: 'wrong-one-1', new_password: 'brand-new-pass-1' }, A)).s === 401);
  ok('change password', (await j('POST', '/api/admin/password', { current_password: 'correct-horse-1', new_password: 'brand-new-pass-1' }, A)).ok);
  ok('old password no longer works', (await j('POST', '/api/login', { password: 'correct-horse-1' })).s === 401);
  ok('new password works', !!(await j('POST', '/api/login', { password: 'brand-new-pass-1' })).token);
  for (let i = 0; i < 5; i++) await j('POST', '/api/login', { password: 'guess-' + i });
  ok('5 wrong tries lock login for a minute', (await j('POST', '/api/login', { password: 'brand-new-pass-1' })).s === 429);

  // ---- start a new event
  ok('new event needs DELETE typed', (await j('POST', '/api/admin/new-event', { confirm: 'yes', event: EVENT }, A)).s === 400);
  ok('new event clears attendees', (await j('POST', '/api/admin/new-event', { confirm: 'DELETE', event: { ...EVENT, title: 'Second Event', capacity: '' } }, A)).ok);
  const ov3 = await j('GET', '/api/admin/overview', null, A);
  ok('fresh list, open again, email still connected, look kept', ov3.attendees.length === 0 && ov3.event.title === 'Second Event' && ov3.event.is_open === 1
    && ov3.event.scan_token === null && ov3.mail.ready && ov3.event.accent === '#aa3300');
  ok('old tickets are gone', (await j('GET', '/api/ticket/' + r0.ticket_id)).s === 404);
  ok('disconnect email', (await j('DELETE', '/api/admin/mail', null, A)).ok && (await j('GET', '/api/admin/overview', null, A)).mail.ready === false);

  // ---- pages
  for (const p of ['/', '/ticket', '/checkin', '/admin', '/poster']) ok(`page ${p} loads`, (await fetch(BASE + p)).status === 200);
  ok('unknown page is a friendly 404', (await fetch(BASE + '/nope')).status === 404);
} catch (e) {
  console.error(e);
  failed++;
}

console.log(`\n${passed} passed, ${failed} failed`);
stop(failed ? 1 : 0);
