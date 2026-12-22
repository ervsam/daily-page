// Shared sign-in helpers. One person uses this site, so there is one passphrase
// (APP_PASSPHRASE) and a signed, long-lived cookie. Changing the passphrase or
// the JSONBin key signs every device out.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const COOKIE = 'daily_session';
const YEAR = 365 * 24 * 60 * 60;

// Pasted values pick up stray spaces and line breaks, so those never count
const clean = s => String(s ?? '').normalize('NFC').trim();
const digest = s => createHash('sha256').update(String(s)).digest();

function secret() {
  const { JSONBIN_KEY } = process.env;
  const passphrase = clean(process.env.APP_PASSPHRASE);
  if (passphrase.length < 12) throw new Error('APP_PASSPHRASE is missing or shorter than 12 characters');
  if (!JSONBIN_KEY) throw new Error('JSONBIN_KEY is missing');
  return digest(`${passphrase}\n${JSONBIN_KEY}`);
}

const sign = value => createHmac('sha256', secret()).update(value).digest('base64url');

export const passphraseMatches = given => {
  secret(); // fail loudly on a half-configured site
  return timingSafeEqual(digest(clean(given)), digest(clean(process.env.APP_PASSPHRASE)));
};

export function sessionCookie() {
  const expires = String(Math.floor(Date.now() / 1000) + YEAR);
  return `${COOKIE}=${expires}.${sign(expires)}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Strict`;
}

export function signedIn(req) {
  const raw = (req.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`));
  const [expires, mac] = (raw || '').slice(COOKIE.length + 1).split('.');
  if (!expires || !mac || !(Number(expires) > Date.now() / 1000)) return false;
  const want = Buffer.from(sign(expires)), got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
