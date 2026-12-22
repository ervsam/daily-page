import { json, signedIn } from '../lib/session.mjs';
import { calendarReady, colorFor, events } from '../lib/google.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const nextDay = d => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
// Google lets the caller choose an event id (letters a-v and digits), so each task
// always maps to the same event and repeating a request can never duplicate it.
const eventId = taskId => 'dt' + Buffer.from(taskId).toString('hex');

async function list(req) {
  const url = `https://api.jsonbin.io/v3/b/${process.env.JSONBIN_ID.trim()}`;
  const headers = { 'X-Access-Key': process.env.JSONBIN_KEY.trim() };
  let res;
  if (req.method === 'GET') res = await fetch(`${url}/latest`, { headers });
  else if (req.method === 'PUT') {
    const body = await req.json().catch(() => null);
    // Never let a malformed request blank the list
    if (!body || typeof body.todos !== 'object' || !Array.isArray(body.habits)) return json({ error: 'bad list' }, 400);
    res = await fetch(url, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } else return json({ error: 'method' }, 405);
  if (!res.ok) { console.error('jsonbin:', req.method, res.status); return json({ error: 'storage' }, 502); }
  return json(req.method === 'GET' ? { record: (await res.json()).record || {} } : { ok: true });
}

// Dated tasks as all-day events. One way only: edits made in Google Calendar stay.
async function calendar(req) {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  if (!calendarReady()) return json({ connected: false });
  const { upsert = [], remove = [] } = await req.json();
  if (upsert.length + remove.length > 25) return json({ error: 'too many' }, 400);
  const done = [];
  for (const { id, title, date } of upsert) {
    if (typeof id !== 'string' || !id || !DATE.test(date) || typeof title !== 'string') continue;
    const body = {
      id: eventId(id), status: 'confirmed', summary: title.slice(0, 300), ...colorFor(title),
      start: { date }, end: { date: nextDay(date) },
      transparency: 'transparent', reminders: { useDefault: false, overrides: [] },
    };
    let res = await events('POST', '', body);
    if (res.status === 409) res = await events('PATCH', body.id, body); // already there, or removed earlier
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
