import { $, $$, api, applyTheme, eventFacts, slotsText } from './app.js';

let event;

init().catch((e) => {
  $('#loading').className = 'card note bad';
  $('#loading').textContent = e.message;
});

async function init() {
  ({ event } = await api('/api/event'));
  $('#loading').hidden = true;
  if (!event) { $('#notReady').hidden = false; return; }

  applyTheme(event.accent);
  document.title = `Register – ${event.title}`;
  $('#brandName').textContent = event.organizer || 'Event Registration';
  $('#formView').hidden = false;
  $('#evTitle').textContent = event.title;
  $('#evFacts').innerHTML = eventFacts(event);
  if (event.description) { $('#evDesc').hidden = false; $('#evDesc').textContent = event.description; }

  const reason = !event.is_open ? 'Registration is closed.'
    : slotsText(event) === 'Full' ? 'Sorry, this event is already full.' : '';
  if (reason) {
    $('#closed').hidden = false;
    $('#closed').textContent = reason;
    $('#form').hidden = true;
  }
}

function showErrors(fields = {}) {
  $$('.field-error').forEach((el) => {
    const msg = fields[el.dataset.for] || '';
    el.textContent = msg;
    $('#' + el.dataset.for).setAttribute('aria-invalid', msg ? 'true' : 'false');
  });
  const first = Object.keys(fields)[0];
  if (first) $('#' + first).focus();
}

// Quick checks in the browser. The server checks everything again.
function check(d) {
  const f = {};
  if (d.full_name.trim().length < 2) f.full_name = 'Please enter your full name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email.trim())) f.email = 'Please enter a valid email address.';
  if (!d.organization.trim()) f.organization = 'Please enter your organization.';
  if (!/^\+?\d{7,15}$/.test(d.contact_no.replace(/[\s().-]/g, ''))) f.contact_no = 'Please enter a valid contact number.';
  return f;
}

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#submit');
  const data = Object.fromEntries(new FormData(e.target));
  const fields = check(data);
  $('#formError').hidden = true;
  showErrors(fields);
  if (Object.keys(fields).length) return;

  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Registering…';
  try {
    const { ticket_id } = await api('/api/register', { method: 'POST', body: data });
    location.href = `/ticket?t=${ticket_id}&new=1`;
  } catch (err) {
    showErrors(err.data?.fields);
    if (!err.data?.fields || err.status === 409) {
      $('#formError').hidden = false;
      $('#formError').textContent = err.message;
    }
    btn.disabled = false;
    btn.textContent = 'Register';
  }
});
