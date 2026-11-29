import { $, $$, api, applyTheme, esc, fmtTime, fmtWhen, store, toast } from './app.js';

let token = store.get('adminToken') || '';
let event = null, attendees = [], mail = { ready: false }, filter = 'all';

/** api() with the login token. Sends you back to the login form when the token has ended. */
async function call(path, opts = {}) {
  try {
    return await api(path, { ...opts, headers: { Authorization: `Bearer ${token}` } });
  } catch (e) {
    if (e.status === 401 && path.startsWith('/api/admin/') && !/password$/.test(path)) logOut();
    throw e;
  }
}

function show(view) {
  for (const id of ['loading', 'setup', 'login', 'dash']) $('#' + id).hidden = id !== view;
  $('#logout').hidden = view !== 'dash';
}

function saveToken(t) { token = t; store.set('adminToken', t); }
function logOut() { saveToken(''); store.set('adminToken', null); start(); }

start();

async function start() {
  if (token) {
    try { return await load(true); } catch (e) { if (e.status !== 401) { toast(e.message); return; } }
  }
  // Not logged in: is this a brand-new site, or do we just need the password?
  try {
    const { needs_setup } = await api('/api/setup');
    show(needs_setup ? 'setup' : 'login');
    $(needs_setup ? '#s_pass' : '#password').focus();
  } catch (e) {
    $('#loading').className = 'card narrow note bad';
    $('#loading').textContent = e.message;
  }
}

// ------------------------------------------------------------------ setup + login

$('#setup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = (m) => { $('#setupError').hidden = !m; $('#setupError').textContent = m || ''; if (m) $('#setupError').scrollIntoView({ block: 'center' }); };
  err('');
  if ($('#s_pass').value !== $('#s_pass2').value) return err('The two passwords are not the same.');
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  try {
    const r = await api('/api/setup', { method: 'POST', body: {
      password: $('#s_pass').value,
      event: { title: $('#s_title').value, starts_at: $('#s_when').value, venue: $('#s_venue').value,
        capacity: $('#s_cap').value, organizer: $('#s_org').value },
    } });
    saveToken(r.token);
    await load(true);
    toast('Your event site is ready');
  } catch (ex) {
    if (ex.status === 409) return start();                          // someone already set it up
    err(ex.message);
  }
  btn.disabled = false;
});

// An old error message should not linger while the organizer is fixing the form.
$('#setup').addEventListener('input', () => { $('#setupError').hidden = true; });

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginError').hidden = true;
  try {
    saveToken((await api('/api/login', { method: 'POST', body: { password: $('#password').value } })).token);
    $('#password').value = '';
    await load(true);
  } catch (ex) {
    if (ex.data?.needs_setup) return start();
    $('#loginError').hidden = false;
    $('#loginError').textContent = ex.message;
  }
});

$('#logout').addEventListener('click', (e) => { e.preventDefault(); logOut(); });

// ------------------------------------------------------------------ dashboard

async function load(first = false) {
  const data = await call('/api/admin/overview');
  ({ event, attendees, mail } = data);
  if (first) { $('#editForm').hidden = true; $('#addForm').hidden = true; }
  show('dash');
  render();
}

function render() {
  renderEvent();
  renderMail();
  renderRows();
}

function renderEvent() {
  const sent = attendees.filter((a) => a.email_status === 'sent').length;
  const unsent = attendees.length - sent;
  applyTheme(event.accent);
  document.title = `${event.title} – Dashboard`;
  $('#dTitle').textContent = event.title;
  $('#dFacts').textContent = `${fmtWhen(event.starts_at)} · ${event.venue}`;
  $('#dOpen').textContent = event.is_open ? 'Registration open' : 'Registration closed';
  $('#dOpen').className = `pill ${event.is_open ? 'ok' : ''}`;
  $('#nReg').textContent = attendees.length;
  $('#nIn').textContent = attendees.filter((a) => a.checked_in).length;
  $('#nMail').textContent = sent;
  $('#nLeft').textContent = event.capacity ? Math.max(event.capacity - attendees.length, 0) : '∞';
  $('#dLink').textContent = `${location.origin}/`;
  $('#toggle').textContent = event.is_open ? 'Close registration' : 'Reopen registration';
  $('#sendUnsent').hidden = !unsent || !mail.ready;
  $('#sendUnsent').textContent = `Send ${unsent} unsent email${unsent === 1 ? '' : 's'}`;

  const scanUrl = event.scan_token ? `${location.origin}/checkin?k=${event.scan_token}` : '';
  $('#scanOff').hidden = Boolean(event.scan_token);
  $('#scanOnBox').hidden = !event.scan_token;
  $('#scanLink').textContent = scanUrl;
  $('#scanOpen').href = scanUrl;
}

function renderMail() {
  $('#todo').hidden = mail.ready;
  $('#mailOn').hidden = !mail.ready;
  $('#mailForm').hidden = mail.ready;
  $('#mailUser').textContent = mail.user || '';
  $('#mailEnvNote').hidden = mail.source !== 'env';
  $('#mailOff').hidden = mail.source === 'env';
  // "Email the ticket" is only possible with email connected. Tick it again once it is.
  const wasOff = $('#a_mail').disabled;
  $('#a_mail').disabled = !mail.ready;
  if (!mail.ready) $('#a_mail').checked = false;
  else if (wasOff) $('#a_mail').checked = true;
}

const MAIL = {
  sent: ['ok', 'Sent'], pending: ['warn', 'Sending'], failed: ['bad', 'Failed'], off: ['', 'Not sent'],
};

function renderRows() {
  const q = $('#q').value.trim().toLowerCase();
  const rows = attendees.filter((a) => {
    if (filter === 'in' && !a.checked_in) return false;
    if (filter === 'out' && a.checked_in) return false;
    if (filter === 'mail' && a.email_status === 'sent') return false;
    return !q || `${a.full_name} ${a.email} ${a.ticket_id} ${a.organization} ${a.contact_no}`.toLowerCase().includes(q);
  });
  $('#count').textContent = `Showing ${rows.length} of ${attendees.length}`;
  $('#rows').innerHTML = rows.length ? rows.map((a) => {
    const [cls, label] = MAIL[a.email_status];
    return `<tr data-id="${a.ticket_id}">
      <td><a class="mono" href="/ticket?t=${a.ticket_id}" target="_blank" rel="noopener">${a.ticket_id}</a>
          <div class="muted small">${esc(fmtTime(a.registered_at))}</div></td>
      <td><b>${esc(a.full_name)}</b>${a.source === 'walkin' ? '<div><span class="pill">Walk-in</span></div>' : ''}</td>
      <td>${esc(a.email)}<div class="muted small">${esc(a.contact_no)}</div></td>
      <td>${esc(a.organization)}</td>
      <td><span class="pill ${cls}" title="${esc(a.email_error || '')}">${label}</span>
          ${a.email_error ? `<div class="muted small" style="max-width:180px">${esc(a.email_error.slice(0, 70))}</div>` : ''}</td>
      <td>${a.checked_in ? `<span class="pill ok">In</span><div class="muted small">${esc(fmtTime(a.checkin_time))}</div>` : '<span class="pill">Not yet</span>'}</td>
      <td><div class="row">
        <button class="btn ghost sm" data-act="checkin" type="button">${a.checked_in ? 'Undo' : 'Check in'}</button>
        <button class="btn ghost sm" data-act="resend" type="button">Resend</button>
        <button class="btn danger sm" data-act="delete" type="button" aria-label="Delete ${esc(a.full_name)}">Delete</button>
      </div></td></tr>`;
  }).join('') : `<tr><td colspan="7" class="muted center" style="padding:28px">${attendees.length ? 'No attendees match.' : 'No one has registered yet. Share your link to get started.'}</td></tr>`;
}

$('#q').addEventListener('input', renderRows);
$('#filters').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  filter = chip.dataset.f;
  $$('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
  renderRows();
});

/** Runs an action, shows any error as a toast, and returns true if it worked. */
async function attempt(fn) {
  try { await fn(); return true; } catch (e) { if (e.status !== 401) toast(e.message); return false; }
}

// One click listener for every row button.
$('#rows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.closest('tr').dataset.id;
  const a = attendees.find((x) => x.ticket_id === id);
  const act = btn.dataset.act;
  if (act === 'delete' && !confirm(`Delete ${a.full_name}'s registration? Their ticket will stop working.`)) return;
  btn.disabled = true;
  await attempt(async () => {
    if (act === 'checkin') {
      await call(`/api/admin/attendees/${id}/checkin`, { method: 'POST', body: { checked_in: !a.checked_in } });
    } else if (act === 'resend') {
      const { sent } = await call(`/api/admin/attendees/${id}/resend`, { method: 'POST' });
      toast(sent ? `Ticket emailed to ${a.email}` : 'Email failed. See the reason in the table.');
    } else {
      await call(`/api/admin/attendees/${id}`, { method: 'DELETE' });
    }
  });
  attempt(load);
});

// ---- event actions

const copyText = async (text, done) => {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { toast('Select the link and copy it'); }
};
$('#copy').addEventListener('click', () => copyText($('#dLink').textContent, 'Registration link copied'));
$('#scanCopy').addEventListener('click', () => copyText($('#scanLink').textContent, 'Scanner link copied'));
$('#refresh').addEventListener('click', () => attempt(load).then((ok) => ok && toast('Updated')));

$('#edit').addEventListener('click', () => {
  const f = $('#editForm');
  f.hidden = !f.hidden;
  if (f.hidden) return;
  $('#e_title').value = event.title;
  $('#e_when').value = event.starts_at;
  $('#e_venue').value = event.venue;
  $('#e_cap').value = event.capacity ?? '';
  $('#e_org').value = event.organizer;
  $('#e_accent').value = event.accent;
  $('#e_desc').value = event.description;
  $('#e_title').focus();
});
$('#e_accent').addEventListener('input', (e) => applyTheme(e.target.value, false));   // live preview
$('#editCancel').addEventListener('click', () => { $('#editForm').hidden = true; applyTheme(event.accent); });
$('#editForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  if (body.capacity === '') body.capacity = null;
  if (await attempt(() => call('/api/admin/event', { method: 'PATCH', body }))) {
    $('#editForm').hidden = true;
    toast('Saved');
    attempt(load);
  }
});

$('#toggle').addEventListener('click', async () => {
  if (await attempt(() => call('/api/admin/event', { method: 'PATCH', body: { is_open: !event.is_open } }))) attempt(load);
});

// ---- scanner link

async function setScan(enabled) {
  return attempt(async () => {
    event.scan_token = (await call('/api/admin/scan-link', { method: 'POST', body: { enabled } })).scan_token;
    renderEvent();
  });
}
$('#scanOn').addEventListener('click', () => setScan(true));
$('#scanNew').addEventListener('click', () => {
  if (confirm('Make a new scanner link? The old link will stop working on every device.')) setScan(true).then((ok) => ok && toast('New scanner link ready'));
});
$('#scanStop').addEventListener('click', () => {
  if (confirm('Turn off the scanner link? Devices using it will stop working.')) setScan(false);
});

// ---- email

$('#mailForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#mailSave');
  $('#mailError').hidden = true;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Sending a test…';
  try {
    const r = await call('/api/admin/mail', { method: 'PUT', body: {
      user: $('#m_user').value, password: $('#m_pass').value,
      host: $('#m_host').value.trim(), port: $('#m_port').value, from: $('#m_from').value.trim(),
    } });
    $('#m_pass').value = '';
    toast(`Connected. Check ${r.user} for the test email.`);
    await load();
  } catch (ex) {
    $('#mailError').hidden = false;
    $('#mailError').textContent = ex.message + (ex.data?.detail ? ` (${ex.data.detail})` : '');
  }
  btn.disabled = false;
  btn.textContent = 'Connect and send a test';
});

$('#mailTest').addEventListener('click', async (e) => {
  e.currentTarget.disabled = true;
  try {
    const r = await call('/api/admin/mail/test', { method: 'POST' });
    toast(`Test email sent to ${r.to}`);
  } catch (ex) { toast(ex.message + (ex.data?.detail ? ` (${ex.data.detail})` : '')); }
  $('#mailTest').disabled = false;
});

$('#mailOff').addEventListener('click', async () => {
  if (!confirm('Disconnect this email? New attendees will not get their ticket by email.')) return;
  if (await attempt(() => call('/api/admin/mail', { method: 'DELETE' }))) attempt(load);
});

// ---- add attendee by hand (walk-ins)

$('#addBtn').addEventListener('click', () => {
  $('#addForm').hidden = !$('#addForm').hidden;
  if (!$('#addForm').hidden) $('#a_name').focus();
});
$('#addCancel').addEventListener('click', () => { $('#addForm').hidden = true; });
$('#addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { ...Object.fromEntries(new FormData(e.target)), checked_in: $('#a_in').checked, send_email: $('#a_mail').checked };
  if (await attempt(() => call('/api/admin/attendees', { method: 'POST', body }))) {
    toast(`${body.full_name} added`);
    for (const id of ['a_name', 'a_email', 'a_org', 'a_contact']) $('#' + id).value = '';
    $('#a_name').focus();
    attempt(load);
  }
});

// ---- bulk

async function downloadCsv() {
  // A normal link can't send the login token, so fetch the file and hand it to the browser.
  const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const res = await fetch(`/api/admin/export.csv?tz=${tz}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('Could not export. Please log in again.');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = (res.headers.get('Content-Disposition') || '').match(/filename="(.+?)"/)?.[1] || 'attendees.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('#csv').addEventListener('click', () => attempt(downloadCsv));

$('#sendUnsent').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  let after = '', sent = 0, failed = 0;
  await attempt(async () => {
    do {
      btn.innerHTML = `<span class="spinner"></span> Sending… ${sent} sent`;
      const r = await call('/api/admin/send-unsent', { method: 'POST', body: { after } });
      sent += r.sent;
      failed += r.failed;
      after = r.next;
    } while (after);
    toast(`${sent} sent${failed ? `, ${failed} failed` : ''}`);
  });
  btn.disabled = false;
  attempt(load);
});

// ---- settings

$('#passForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { current_password: $('#p_cur').value, new_password: $('#p_new').value };
  if (await attempt(() => call('/api/admin/password', { method: 'POST', body }))) {
    e.target.reset();
    toast('Password changed');
  }
});

$('#newForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('#n_confirm').value !== 'DELETE') return toast('Type DELETE in capital letters to confirm.');
  const done = await attempt(async () => {
    if (attendees.length) await downloadCsv();                     // keep a copy before anything is deleted
    await call('/api/admin/new-event', { method: 'POST', body: {
      confirm: 'DELETE',
      event: { title: $('#n_title').value, starts_at: $('#n_when').value, venue: $('#n_venue').value, capacity: $('#n_cap').value },
    } });
  });
  if (!done) return;
  e.target.reset();
  e.target.closest('details').open = false;
  toast('New event started');
  await attempt(() => load(true));
  scrollTo({ top: 0 });
});

// Keep the numbers fresh while the dashboard is open (for event day),
// but never while the organizer is typing in a form.
setInterval(() => {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(document.activeElement?.tagName);
  if (!document.hidden && token && !$('#dash').hidden && !typing && $('#editForm').hidden) attempt(load);
}, 30000);
