import { $, api, applyTheme, esc, fmtWhen, ICON } from './app.js';

const params = new URLSearchParams(location.search);
const id = (params.get('t') || '').toUpperCase();

load().catch((e) => {
  $('#loading').className = 'card note bad';
  $('#loading').textContent = e.status === 404 ? 'Ticket not found. Please check the link in your email.' : e.message;
});

async function load() {
  if (!/^TKT-[2-9A-HJ-NP-Z]{10}$/.test(id)) throw Object.assign(new Error(), { status: 404 });
  const { ticket: t } = await api(`/api/ticket/${id}`);
  applyTheme(t.accent);
  document.title = `Ticket ${t.ticket_id} – ${t.title}`;
  $('#brandName').textContent = t.organizer || 'Event Registration';
  $('#loading').hidden = true;
  $('#ticket').hidden = false;
  $('#welcome').hidden = !params.has('new');
  $('#title').textContent = t.title;
  $('#qr').src = `/qr/${t.ticket_id}.png`;
  $('#qr').alt = `QR code for ticket ${t.ticket_id}`;
  $('#tid').textContent = t.ticket_id;
  $('#inBadge').hidden = !t.checked_in;
  $('#name').textContent = t.full_name;
  $('#org').textContent = t.organization;
  $('#facts').innerHTML = `<div class="facts">
    <div>${ICON.when}<span>${esc(fmtWhen(t.starts_at, true))}</span></div>
    <div>${ICON.where}<span>${esc(t.venue)}</span></div></div>`;
  $('#download').href = `/qr/${t.ticket_id}.png`;
  $('#download').download = `${t.ticket_id}.png`;
  showMail(t);

  // The email is sent in the background right after registering.
  // Check back a few times so the message updates by itself.
  for (let tries = 0; t.email_status === 'pending' && tries < 5; tries++) {
    await new Promise((r) => setTimeout(r, 2500));
    try { Object.assign(t, (await api(`/api/ticket/${id}`)).ticket); } catch { break; }
    showMail(t);
  }
}

function showMail(t) {
  const el = $('#mail');
  if (t.email_status === 'sent') el.innerHTML = `A copy was sent to <b>${esc(t.email)}</b>. Check Spam if you can't find it.`;
  else if (t.email_status === 'pending') el.innerHTML = `<span class="spinner"></span> Sending a copy to <b>${esc(t.email)}</b>…`;
  else el.textContent = "We couldn't email this ticket yet. Please download the QR code or take a screenshot.";
}

$('#print').addEventListener('click', () => print());
