import { $, api, applyTheme, esc, fmtWhen, ICON } from './app.js';

load().catch((e) => {
  $('#loading').className = 'card note bad';
  $('#loading').textContent = e.message;
});

async function load() {
  const { event: ev } = await api('/api/event');
  if (!ev) throw new Error('This event site is not set up yet.');
  applyTheme(ev.accent);
  document.title = `Poster – ${ev.title}`;
  $('#loading').hidden = true;
  $('#poster').hidden = false;
  $('#title').textContent = ev.title;
  $('#facts').innerHTML = `<div class="facts">
    <div>${ICON.when}<span>${esc(fmtWhen(ev.starts_at, true))}</span></div>
    <div>${ICON.where}<span>${esc(ev.venue)}</span></div></div>`;
  $('#qr').src = $('#download').href = '/qr/register.png';
  $('#link').textContent = location.origin.replace(/^https?:\/\//, '');
}

$('#print').addEventListener('click', () => print());
