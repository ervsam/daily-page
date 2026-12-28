import { createHash } from 'node:crypto';
import { json, signedIn } from '../lib/session.mjs';
import { calendarReady, colorFor, events } from '../lib/google.mjs';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const nextDay = d => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
// Google lets the caller choose an event id (letters a-v and digits), so each task
// always maps to the same event and repeating a request can never duplicate it.
const eventId = taskId => 'dt' + Buffer.from(taskId).toString('hex');

// Names the contents of a stored list, whatever order its keys come back in, so
// a save can say which copy it was made from. It is worked out from the data and
// not kept in it, so a change written by anything else is noticed too.
const canon = v => Array.isArray(v) ? `[${v.map(canon)}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`)}}`
  : JSON.stringify(v);
const revOf = record => createHash('sha256').update(canon(record)).digest('base64url').slice(0, 22);

async function list(req) {
  if (req.method !== 'GET' && req.method !== 'PUT') return json({ error: 'method' }, 405);
  const url = `https://api.jsonbin.io/v3/b/${process.env.JSONBIN_ID.trim()}`;
  const headers = { 'X-Access-Key': process.env.JSONBIN_KEY.trim() };
  const refused = res => { console.error('jsonbin:', req.method, res.status); return json({ error: 'storage', status: res.status }, 502); };

  let body;
  if (req.method === 'PUT') {
    body = await req.json().catch(() => null);
    // Never let a malformed request blank the list
    if (!body || !body.todos || typeof body.todos !== 'object' || !Array.isArray(body.habits)) return json({ error: 'bad list' }, 400);
  }

  const now = await fetch(`${url}/latest`, { headers });
  if (!now.ok) return refused(now);
  const record = (await now.json()).record || {}, rev = revOf(record);
  if (req.method === 'GET') return json({ record, rev });

  // Another device saved since this copy was fetched: hand its version back to be
  // merged. JSONBin has no conditional write, so two saves landing within the
  // same moment can still cross; this closes the minutes-long gap, not that one.
  if (req.headers.get('x-list-rev') !== rev) return json({ error: 'changed', record, rev }, 409);
  const res = await fetch(url, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) return refused(res);
  return json({ ok: true, rev: revOf((await res.json().catch(() => ({}))).record || body) });
}

// Dated tasks as all-day events, or an hour long when they have a time. One way only: edits made in Google Calendar stay.
async function calendar(req) {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  if (!calendarReady()) return json({ connected: false });
  const { upsert = [], remove = [] } = await req.json();
  if (upsert.length + remove.length > 25) return json({ error: 'too many' }, 400);
  const done = [];
  for (const { id, title, date, time, zone } of upsert) {
    if (typeof id !== 'string' || !id || !DATE.test(date) || typeof title !== 'string') continue;
    const timed = TIME.test(time) && typeof zone === 'string' && zone;
    const until = timed && `${String((Number(time.slice(0, 2)) + 1) % 24).padStart(2, '0')}${time.slice(2)}`;
    const body = {
      id: eventId(id), status: 'confirmed', summary: title.slice(0, 300), ...colorFor(title),
      start: timed ? { dateTime: `${date}T${time}:00`, timeZone: zone } : { date },
      end: timed ? { dateTime: `${until < time ? nextDay(date) : date}T${until}:00`, timeZone: zone } : { date: nextDay(date) },
      transparency: timed ? 'opaque' : 'transparent', reminders: { useDefault: false, overrides: [] },
    };
    let res = await events('POST', '', body);
    if (res.status === 409) { // already there, or removed earlier. A patch merges, so the other kind of start is cleared
      const off = timed ? { date: null } : { dateTime: null, timeZone: null };
      res = await events('PATCH', body.id, { ...body, start: { ...body.start, ...off }, end: { ...body.end, ...off } });
    }
    if (res.ok) done.push(id); else console.error('calendar upsert:', res.status);
  }
  for (const id of remove) {
    if (typeof id !== 'string' || !id) continue;
    const res = await events('DELETE', eventId(id));
    if (res.ok || res.status === 404 || res.status === 410) done.push(id); else console.error('calendar remove:', res.status);
  }
  return json({ connected: true, done });
}

// A focus block as a timed event: POST starts one, PATCH moves its end
async function focus(req) {
  if (!calendarReady()) return json({ connected: false });
  const b = await req.json().catch(() => ({}));
  if (req.method === 'POST') {
    const minutes = Number(b.minutes);
    if (typeof b.title !== 'string' || !(minutes >= 1 && minutes <= 180)) return json({ error: 'bad block' }, 400);
    const start = Date.now();
    const res = await events('POST', '', {
      summary: b.title.slice(0, 300), ...colorFor(b.title),
      start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + minutes * 60000).toISOString() },
      reminders: { useDefault: false, overrides: [] },
    });
    if (!res.ok) { console.error('focus start:', res.status); return json({ error: 'calendar' }, 502); }
    return json({ connected: true, id: (await res.json()).id });
  }
  if (req.method === 'PATCH') {
    const start = Number(b.start), end = Number(b.end);
    if (!/^[a-v0-9]{5,1024}$/.test(b.id || '') || !(end > 0 && start > 0)) return json({ error: 'bad block' }, 400);
    // Stopped almost at once: a false start, not time spent
    const res = end - start < 120000 ? await events('DELETE', b.id)
      : await events('PATCH', b.id, { end: { dateTime: new Date(end).toISOString() } });
    return json({ connected: true, ok: res.ok });
  }
  return json({ error: 'method' }, 405);
}

const routes = { '/api/list': list, '/api/calendar': calendar, '/api/focus': focus };

export default async req => {
  try {
    if (!signedIn(req)) return json({ error: 'signed out' }, 401);
    return await routes[new URL(req.url).pathname](req);
  } catch (e) {
    console.error('api:', e.message);
    return json({ error: 'server' }, 500);
  }
};

// Netlify reads this without running the file, so the paths must be spelled out
export const config = { path: ['/api/list', '/api/calendar', '/api/focus'] };
