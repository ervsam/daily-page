// Google Calendar through a service account: the calendar is shared with the
// account's email, so there is no sign-in screen and no token to refresh by hand.
import { createSign } from 'node:crypto';

let cached = null;

export const calendarReady = () => !!(process.env.GOOGLE_SERVICE_ACCOUNT && process.env.GOOGLE_CALENDAR_ID);

async function accessToken() {
  if (cached && cached.until > Date.now()) return cached.token;
  const account = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const part = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/calendar.events',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(account.private_key.replace(/\\n/g, '\n'), 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  if (!res.ok) throw new Error(`Google token ${res.status}`);
  const { access_token, expires_in } = await res.json();
  cached = { token: access_token, until: Date.now() + (expires_in - 120) * 1000 };
  return access_token;
}

export async function events(method, id = '', body) {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(process.env.GOOGLE_CALENDAR_ID)}/events`;
  return fetch(id ? `${base}/${encodeURIComponent(id)}` : base, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
}

// Work-shaped tasks are purple (Grape, 3); everything else keeps the default
export const colorFor = title =>
  /\b(jobs?|job app|applications?|interview|resume|cover letter|linkedin|waves|tutor(ing)?)\b/i.test(title) ? { colorId: '3' } : {};
