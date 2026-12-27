// The front door (role "frontdoor", the public Sprite).
//  - Landing page and email-code sign-in (codes go out from the elf's own AgentMail inbox).
//  - Each person is given their OWN elf: a separate, hardware-isolated Sprite forked from
//    this one. Elves are pre-forked and asleep until claimed (the Free plan allows 3 Sprites,
//    so: this front door + 2 personal elves, then a waitlist).
//  - Every /api call from a signed-in person is proxied over Fly's private network
//    (http://http--<elf>.sprite.internal) to their elf. Elf URLs are never public.
//  - Visitors who are not signed in can use the demo desk on this Sprite, rate limited.
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import * as mail from './mail.js';

const POOL = (process.env.PAPERELF_POOL || 'paperelf-u-1,paperelf-u-2').split(',').map((s) => s.trim()).filter(Boolean);
const SESSION_DAYS = 14;
const CODE_TTL_MS = 10 * 60 * 1000;
const DIR = path.dirname(store.UPLOADS);
const FILE = path.join(DIR, 'frontdoor.json');

let fd = { users: {}, sessions: {}, codes: {}, waitlist: [], demoUploads: [] };
try { fd = { ...fd, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first run */ }
const save = () => { const t = `${FILE}.tmp`; fs.writeFileSync(t, JSON.stringify(fd, null, 2)); fs.renameSync(t, FILE); };

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const normEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(e);

function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export function currentUser(req) {
  const sid = cookie(req, 'pe_session');
  if (!sid) return null;
  const s = fd.sessions[hash(sid)];
  if (!s || s.expires < Date.now()) return null;
  return fd.users[s.email] || null;
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function body(req, limit = 8192) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('Too large'), { status: 413 }); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

// Simple per-key rate limit.
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now); hits.set(key, list);
  return list.length > max;
}

function claimedElves() { return new Set(Object.values(fd.users).map((u) => u.elf).filter(Boolean)); }
export function poolStatus() {
  const taken = claimedElves();
  return { total: POOL.length, free: POOL.filter((e) => !taken.has(e)).length, waitlist: fd.waitlist.length };
}

// Ask an elf over the private network. The connection wakes it if it is asleep.
function elfRequest(elf, method, p, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = payload ? Buffer.from(JSON.stringify(payload)) : null;
    const req = http.request({ host: `http--${elf}.sprite.internal`, port: 80, path: p, method, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers }, timeout: 60000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('timeout', () => req.destroy(new Error('Your elf took too long to wake up')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function startSignIn(req, res) {
  const b = await body(req);
  const email = normEmail(b.email);
  const name = String(b.name || '').trim().slice(0, 40) || email.split('@')[0];
  if (!validEmail(email)) return json(res, 400, { error: 'Please enter a valid email address' });
  if (limited(`code:${email}`, 3, 15 * 60 * 1000) || limited(`ip:${req.socket.remoteAddress}`, 10, 60 * 60 * 1000)) return json(res, 429, { error: 'Too many codes requested. Try again in a few minutes.' });
  if (!(await mail.isConnected())) return json(res, 503, { error: 'Sign-in email is not set up yet' });
  const code = String(crypto.randomInt(100000, 1000000));
  fd.codes[email] = { code: hash(code), name, expires: Date.now() + CODE_TTL_MS, tries: 0 };
  save();
  await mail.send({
    to: email,
    subject: `Your Paper Elf code: ${code}`,
    text: `Your Paper Elf sign-in code is ${code}. It expires in 10 minutes. If you did not ask for it, ignore this email.`,
    html: `<div style="font-family:Inter,Arial,sans-serif;background:#ebdcc8;padding:28px 0"><div style="max-width:440px;margin:auto;background:#fbf7ed;border-radius:16px;padding:26px;border:1px solid #e4d8c5"><div style="font:700 22px Georgia,serif;color:#8a5a2b">Your sign-in code</div><div style="font:700 38px/1.2 Georgia,serif;letter-spacing:.14em;margin:14px 0;color:#1f1a17">${code}</div><div style="color:#6e6257;font-size:14px">It expires in 10 minutes. If you did not ask for it, you can ignore this email.</div></div></div>`,
  });
  return json(res, 200, { ok: true });
}

async function verifySignIn(req, res) {
  const b = await body(req);
  const email = normEmail(b.email);
  const entry = fd.codes[email];
  if (!entry || entry.expires < Date.now()) return json(res, 400, { error: 'That code has expired. Ask for a new one.' });
  if (entry.tries >= 5) return json(res, 429, { error: 'Too many wrong codes. Ask for a new one.' });
  if (hash(String(b.code || '').trim()) !== entry.code) { entry.tries += 1; save(); return json(res, 400, { error: 'That code is not right' }); }
  delete fd.codes[email];

  let user = fd.users[email];
  if (!user) {
    const taken = claimedElves();
    const elf = POOL.find((e) => !taken.has(e)) || null;
    user = fd.users[email] = { email, name: entry.name, elf, createdAt: new Date().toISOString() };
    if (!elf) {
      if (!fd.waitlist.includes(email)) fd.waitlist.push(email);
    } else {
      // The elf wakes on this request, wipes the copied demo data and becomes this person's.
      const r = await elfRequest(elf, 'POST', '/internal/claim', { owner: entry.name, ownerEmail: email });
      if (r.status !== 200) { user.elf = null; fd.waitlist.push(email); store.log('error', `Could not set up ${elf}: ${r.status}`); }
      else store.log('note', `${entry.name} got their own elf (${elf})`);
    }
  }
  const sid = crypto.randomBytes(32).toString('base64url');
  fd.sessions[hash(sid)] = { email, expires: Date.now() + SESSION_DAYS * 864e5 };
  save();
  return json(res, 200, { ok: true, elf: user.elf, waitlisted: !user.elf }, {
    'set-cookie': `pe_session=${sid}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`,
  });
}

function signOut(req, res) {
  const sid = cookie(req, 'pe_session');
  if (sid) { delete fd.sessions[hash(sid)]; save(); }
  return json(res, 200, { ok: true }, { 'set-cookie': 'pe_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
}

// Proxy a signed-in person's /api request to their own elf, streaming both ways (SSE too).
function proxy(req, res, elf) {
  const up = http.request({ host: `http--${elf}.sprite.internal`, port: 80, path: req.url, method: req.method, headers: { ...req.headers, host: `http--${elf}.sprite.internal`, cookie: '' }, timeout: 120000 }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', (e) => { if (!res.headersSent) json(res, 502, { error: `Your elf is waking up. Try again in a moment. (${e.message})` }); else res.end(); });
  req.pipe(up);
}

// Returns true when the front door handled the request.
export async function handleFrontDoor(req, res, url) {
  const p = url.pathname;
  if (req.method === 'POST' && p === '/auth/start') { await startSignIn(req, res); return true; }
  if (req.method === 'POST' && p === '/auth/verify') { await verifySignIn(req, res); return true; }
  if (req.method === 'POST' && p === '/auth/signout') { signOut(req, res); return true; }
  if (req.method === 'GET' && p === '/auth/me') {
    const u = currentUser(req);
    json(res, 200, { user: u ? { name: u.name, email: u.email, elf: u.elf, waitlisted: !u.elf } : null, pool: poolStatus() });
    return true;
  }
  // Calendar apps cannot sign in, so a personal elf's feed is reachable by its secret path only.
  const cal = p.match(/^\/cal\/u\/(paperelf-u-[a-z0-9-]+)\/([a-f0-9]{32})\/paperelf\.ics$/);
  if (req.method === 'GET' && cal && POOL.includes(cal[1])) {
    req.url = `/cal/${cal[2]}/paperelf.ics`;
    proxy(req, res, cal[1]);
    return true;
  }
  const user = currentUser(req);
  if (user?.elf && p.startsWith('/api/')) { proxy(req, res, user.elf); return true; }
  // Demo desk (this Sprite's own data) for visitors: reading is free, model calls are rate limited.
  if (!user?.elf && req.method === 'POST' && /^\/api\/(upload|lab\/attack|ask|voice|doc\/[a-f0-9]+\/retry)$/.test(p)) {
    if (limited(`demo:${req.socket.remoteAddress}`, 8, 60 * 60 * 1000) || limited('demo:all', 60, 60 * 60 * 1000)) {
      json(res, 429, { error: 'The demo desk is busy. Sign in to get your own elf.' });
      return true;
    }
  }
  return false;
}

// Elf side: become this person's elf. Wipes everything copied from the template.
export function claimHandler(applyClaim) {
  return async (req, res) => {
    const b = await body(req);
    if (store.getState().settings?.claimedBy) return json(res, 409, { error: 'This elf already has an owner' });
    applyClaim({ owner: String(b.owner || '').slice(0, 40), ownerEmail: normEmail(b.ownerEmail) });
    return json(res, 200, { ok: true });
  };
}
