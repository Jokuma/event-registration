// Admin password + login sessions.
// Sessions are not stored in the database: the token is signed with a secret key,
// so checking it costs zero DB queries.

const enc = new TextEncoder();
const SESSION_DAYS = 7;
const PBKDF2_ROUNDS = 6000;                                  // kept modest to fit Cloudflare's free CPU limit
const ID_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';        // no 0/O/1/I, easy to read and type

/** Random ID from a safe alphabet, e.g. randomId(10, 'TKT-'). */
export function randomId(length, prefix = '') {
  let id = prefix;
  for (const b of crypto.getRandomValues(new Uint8Array(length))) id += ID_CHARS[b & 31];
  return id;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Compares two strings without leaking where they differ (stops timing attacks). */
export async function safeEqual(a, b) {
  const [x, y] = await Promise.all([a, b].map(async (s) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(s))))));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Salted, slow hash of the admin password. The password itself is never stored. */
export async function hashPassword(password, salt = randomId(16), rounds = PBKDF2_ROUNDS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: rounds }, key, 256);
  return { salt, rounds, hash: hex(bits) };
}

export async function checkPassword(password, stored) {
  const { hash } = await hashPassword(password, stored.salt, stored.rounds);
  return safeEqual(hash, stored.hash);
}

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The signing key is made once, kept in the database, and cached in memory.
// No one has to invent or configure it.
let cachedSecret;
async function getSecret(env) {
  if (cachedSecret) return cachedSecret;
  const [, row] = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('secret', ?)").bind(randomId(48)),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'secret'"),
  ]);
  return (cachedSecret = row.results[0].value);
}

export async function makeSession(env) {
  const exp = String(Date.now() + SESSION_DAYS * 864e5);
  return `${exp}.${await hmac(await getSecret(env), 'admin.' + exp)}`;
}

export async function isAdmin(request, env) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const [exp, sig] = token.split('.');
  if (!sig || !(Number(exp) > Date.now())) return false;
  return safeEqual(sig, await hmac(await getSecret(env), 'admin.' + exp));
}
