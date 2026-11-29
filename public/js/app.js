// Small helpers shared by every page.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** fetch() wrapper: sends/reads JSON and throws an Error with the server's message. */
export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('No internet connection. Please try again.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status, data });
  return data;
}

// The event time is stored as typed ('2026-12-05T13:00') and shown exactly like that,
// with no time zone math, so it reads the same for everyone.
/** '2026-12-05T13:00' -> 'Sat, Dec 5, 2026, 1:00 PM' */
export function fmtWhen(startsAt, long = false) {
  const d = new Date(`${startsAt}:00Z`);
  if (isNaN(d)) return startsAt;
  return d.toLocaleString('en-US', long
    ? { timeZone: 'UTC', dateStyle: 'full', timeStyle: 'short' }
    : { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
/** unix seconds -> 'Dec 5, 1:02 PM' in the viewer's own time zone */
export const fmtTime = (sec) => (sec ? new Date(sec * 1000).toLocaleString('en-US',
  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

let toastTimer;
export function toast(message) {
  let el = $('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.append(el); }
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

/** Storage that never throws (private windows can block it). */
export const store = {
  get(key, area = localStorage) { try { return area.getItem(key); } catch { return null; } },
  set(key, value, area = localStorage) { try { value == null ? area.removeItem(key) : area.setItem(key, value); } catch { /* ignore */ } },
};

export const ICON = {
  when: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16" rx="2"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/></svg>',
  where: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  seats: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/></svg>',
};

/** "12 slots left" text for an event, or '' when there is no limit. */
export function slotsText(ev) {
  if (ev.capacity == null) return '';
  const left = Math.max(ev.capacity - ev.registered, 0);
  return left === 0 ? 'Full' : `${left} slot${left === 1 ? '' : 's'} left`;
}

export function eventFacts(ev) {
  const slots = slotsText(ev);
  return `<div class="facts">
    <div>${ICON.when}<span>${esc(fmtWhen(ev.starts_at))}</span></div>
    <div>${ICON.where}<span>${esc(ev.venue)}</span></div>
    ${slots ? `<div>${ICON.seats}<span>${slots}</span></div>` : ''}
  </div>`;
}

/**
 * Paints the page in the organizer's theme color. The text on top of it turns
 * black or white by itself so it stays readable with any color.
 */
export function applyTheme(accent, remember = true) {
  if (!/^#[0-9a-f]{6}$/i.test(accent || '')) return;
  const n = parseInt(accent.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  const root = document.documentElement.style;
  root.setProperty('--brand', accent);
  root.setProperty('--brand-ink', lum > 0.6 ? '#111' : '#fff');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', accent);
  if (remember) store.set('accent', accent);
}

// Use the color from the last visit right away, so the page doesn't flash the default one.
applyTheme(store.get('accent'), false);
