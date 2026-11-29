import { $, api, applyTheme, esc, fmtTime, fmtWhen, store } from './app.js';

// The scanner link looks like /checkin?k=<secret>. The secret says which event this
// device may check people in for, so door staff never type a password.
const fromUrl = new URLSearchParams(location.search).get('k');
const key = fromUrl || store.get('scanKey') || '';
let event, scanner, audio, busy = false, lastCode = '', lastAt = 0, facing = 'environment';
const auth = () => ({ 'X-Scan-Token': key });

open();

async function open() {
  if (!key) return block();
  try {
    ({ event } = await api('/api/scan/event', { headers: auth() }));
  } catch (e) {
    return block(e.status === 401 ? e.message : `${e.message} Reload the page to try again.`, e.status === 401);
  }
  applyTheme(event.accent);
  store.set('scanKey', key);                                      // so a reload without ?k= still works
  $('#loading').hidden = true;
  $('#scanner').hidden = false;
  document.title = `Check-in – ${event.title}`;
  $('#evTitle').textContent = event.title;
  $('#evWhen').textContent = `${fmtWhen(event.starts_at)} · ${event.venue}`;
  showStats(event);
  // Browsers only allow sound after a tap, and asking for the camera right after a tap
  // is clearer for people. If camera access was already given, start by ourselves.
  let granted = false;
  try { granted = (await navigator.permissions.query({ name: 'camera' })).state === 'granted'; } catch { /* not supported */ }
  if (granted) startCamera();
}

function block(message, forget) {
  if (forget) store.set('scanKey', null);
  stopCamera();
  $('#loading').hidden = true;
  $('#scanner').hidden = true;
  $('#blocked').hidden = false;
  if (message) $('#blockedMsg').textContent = message;
}

function showStats(s) {
  $('#sIn').textContent = s.checked_in;
  $('#sReg').textContent = s.registered;
  $('#sLeft').textContent = s.registered - s.checked_in;
  $('#sBar').style.width = s.registered ? `${(s.checked_in / s.registered) * 100}%` : '0';
}

// Other devices may be checking people in too: refresh the numbers now and then.
setInterval(async () => {
  if (document.hidden || !event || $('#scanner').hidden || busy) return;
  try { showStats((await api('/api/scan/event', { headers: auth() })).event); }
  catch (e) { if (e.status === 401) block(e.message, true); }
}, 20000);

// ------------------------------------------------------------------ camera

$('#startCam').addEventListener('click', () => { audio = audio || newAudio(); startCamera(); });

async function startCamera() {
  const msg = $('#camMsg');
  $('#startCam').hidden = true;
  $('#viewer').hidden = false;
  try {
    // The scanner library is only downloaded when the camera is really needed.
    const { default: QrScanner } = await import('/vendor/qr-scanner.min.js');
    scanner = new QrScanner($('#video'), (r) => onScan(r.data), {
      returnDetailedScanResult: true, preferredCamera: facing, maxScansPerSecond: 12,
      onDecodeError: () => {},
    });
    await scanner.start();
    msg.hidden = true;
    $('#frame').hidden = false;
    $('#flip').hidden = (await QrScanner.listCameras()).length < 2;
    $('#torch').hidden = !(await scanner.hasFlash());
    keepAwake();
  } catch (e) {
    msg.hidden = false;
    msg.innerHTML = `<span>Camera is not available${e ? ` (${esc(String(e.message || e))})` : ''}.<br>
      Allow camera access, or use a USB scanner or type the Ticket ID below.</span>`;
    $('#code').focus();
  }
}

function stopCamera() {
  if (scanner) { scanner.destroy(); scanner = null; }
}

$('#flip').addEventListener('click', async () => {
  facing = facing === 'environment' ? 'user' : 'environment';
  if (scanner) await scanner.setCamera(facing);
});
$('#torch').addEventListener('click', () => scanner && scanner.toggleFlash());

async function keepAwake() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && scanner) keepAwake();                   // the lock is dropped when the tab is hidden
});

// ------------------------------------------------------------------ check-in

function onScan(text) {
  const t = Date.now();
  if (busy || (text === lastCode && t - lastAt < 4000)) return;   // ignore the same ticket held in view
  lastCode = text;
  lastAt = t;
  checkIn(text);
}

$('#manual').addEventListener('submit', (e) => {
  e.preventDefault();
  audio = audio || newAudio();
  const v = $('#code').value.trim();
  if (v && !busy) checkIn(v);
  $('#code').value = '';
});

async function checkIn(text) {
  busy = true;
  let r;
  try {
    r = await api('/api/scan/checkin', { method: 'POST', headers: auth(), body: { ticket_id: text } });
  } catch (e) {
    busy = false;
    if (e.status === 401) return block(e.message, true);
    r = { status: 'invalid', message: e.message };
    lastCode = '';                                                // allow a quick retry after a network error
  }
  busy = false;
  if (r.stats) showStats(r.stats);
  showResult(r);
}

const TITLES = { ok: 'Checked in', already: 'Already checked in', invalid: 'Invalid ticket' };

function showResult(r) {
  const el = $('#result');
  el.className = `result ${r.status}`;
  const when = r.status === 'already' && r.checkin_time ? ` at ${fmtTime(r.checkin_time)}` : '';
  el.innerHTML = `<div class="big">${TITLES[r.status]}</div>
    ${r.full_name ? `<div class="who">${esc(r.full_name)}</div><div class="small">${esc(r.organization || '')}</div>` : ''}
    ${r.status === 'ok' ? '' : `<div class="small" style="margin-top:4px">${esc(r.message || '')}${esc(when)}</div>`}`;
  beep(r.status);

  const log = $('#log');
  if (log.firstElementChild?.classList.contains('muted')) log.innerHTML = '';
  const li = document.createElement('li');
  li.innerHTML = `<span class="dot ${r.status}"></span><span><b>${esc(r.full_name || r.ticket_id || 'Unknown code')}</b>
    <span class="muted"> · ${TITLES[r.status]} · ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></span>`;
  log.prepend(li);
  while (log.children.length > 30) log.lastElementChild.remove();
}

function newAudio() {
  try { return new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
}
function beep(status) {
  navigator.vibrate?.(status === 'ok' ? 80 : [80, 60, 80]);
  if (!audio) return;
  try {
    const tones = status === 'ok' ? [[880, 0, 0.12]] : status === 'already' ? [[440, 0, 0.12], [440, 0.18, 0.12]] : [[200, 0, 0.4]];
    for (const [freq, at, len] of tones) {
      const osc = audio.createOscillator(), gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.value = 0.2;
      osc.connect(gain).connect(audio.destination);
      osc.start(audio.currentTime + at);
      osc.stop(audio.currentTime + at + len);
    }
  } catch { /* no sound */ }
}
