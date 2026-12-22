import { json, passphraseMatches, sessionCookie } from '../lib/session.mjs';

export default async req => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  try {
    const { passphrase } = await req.json().catch(() => ({}));
    if (typeof passphrase !== 'string' || !passphraseMatches(passphrase)) return json({ error: 'wrong passphrase' }, 401);
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie() });
  } catch (e) {
    console.error('login:', e.message);
    return json({ error: 'not configured' }, 500);
  }
};

// Slows down guessing
export const config = {
  path: '/api/login',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
