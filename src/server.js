// Paper Elf web server: the dashboard, a live event stream, uploads, and the calendar feed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';
import { enqueue, pollBox, pollInbox, mimeFor } from './pipeline.js';
import { composeBrief, sendBrief } from './brief.js';
import * as mail from './mail.js';
import { buildIcs } from './ics.js';
import { auditKeys } from './keyaudit.js';
import { connectorSummary } from './gateway.js';
import { activeModel } from './llm.js';
import * as box from './box.js';
import { runAttack } from './lab.js';
import { explainDocument, LANGUAGES } from './explain.js';
import { askQuestion } from './ask.js';
import { transcribe } from './voice.js';
import { engine as memoryEngine, remember } from './memory.js';
import { handleFrontDoor, claimHandler, poolStatus } from './frontdoor.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8080);
const MAX_UPLOAD = 20 * 1024 * 1024;

// One codebase, three roles, decided by the Sprite's own name:
//   paperelf          -> front door: landing page, sign-in, demo desk, proxy to personal elves
//   paperelf-u-<n>    -> a personal elf (private; reached only over Fly's internal network)
//   anything else     -> standalone (local development)
const NAME = process.env.SPRITE_NAME || os.hostname();
const ROLE = process.env.PAPERELF_ROLE || (NAME === 'paperelf' ? 'frontdoor' : NAME.startsWith('paperelf-u-') ? 'elf' : 'standalone');

// The calendar feed is the only thing served publicly, behind an unguessable path.
const calTokenFile = path.join(path.dirname(store.UPLOADS), 'calendar-token');
let CAL_TOKEN;
try { CAL_TOKEN = fs.readFileSync(calTokenFile, 'utf8').trim(); } catch {
  CAL_TOKEN = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(calTokenFile, CAL_TOKEN);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('File too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const publicDoc = ({ text, ...d }) => d;

async function snapshot() {
  const s = store.getState();
  const [connectors, model, boxConnected] = await Promise.all([connectorSummary(), activeModel().catch(() => null), box.isConnected()]);
  return {
    documents: s.documents.map(publicDoc),
    activity: s.activity.slice(0, 80),
    blocked: s.blocked.slice(0, 50),
    connectors,
    model: model ? { provider: model.provider, model: model.model } : null,
    boxConnected,
    owner: s.settings?.owner || process.env.PAPERELF_OWNER || 'Clara M.',
    role: ROLE,
    boxRoot: s.settings?.boxRoot || 'Paper Elf',
    inbox: store.getState().inbox,
    ownerEmailSet: Boolean(store.getState().settings?.ownerEmail || process.env.PAPERELF_OWNER_EMAIL),
    memory: { engine: await memoryEngine().catch(() => 'local') },
    calendarPath: ROLE === 'elf' ? `/cal/u/${NAME}/${CAL_TOKEN}/paperelf.ics` : `/cal/${CAL_TOKEN}/paperelf.ics`,
  };
}

const clients = new Set();
store.onChange((type, payload) => {
  const data = `event: ${type}\ndata: ${JSON.stringify(type === 'document' ? publicDoc(payload) : payload)}\n\n`;
  for (const res of clients) res.write(data);
});

const VERSION = Date.now().toString(36);
function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (ROLE === 'frontdoor' && (p === '/' || p === '/welcome')) p = '/landing.html';
  else if (p === '/how') p = '/how.html';
  else if (p === '/' || !path.extname(p)) p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'not found' });
    const ext = path.extname(file);
    // Stamp asset URLs with this server's start time so every deploy busts caches.
    if (ext === '.html' || ext === '.js') buf = Buffer.from(buf.toString('utf8').replaceAll('__V__', VERSION));
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-store' : 'no-cache' });
    res.end(buf);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (ROLE === 'frontdoor' && (await handleFrontDoor(req, res, url))) return;
    if (ROLE === 'elf' && req.method === 'POST' && p === '/internal/claim') return claimHandler(applyClaim)(req, res);
    if (req.method === 'GET' && p === '/api/pool') return send(res, 200, ROLE === 'frontdoor' ? poolStatus() : {});
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, await snapshot());

    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }

    if (req.method === 'POST' && p === '/api/upload') {
      const name = decodeURIComponent(req.headers['x-filename'] || 'upload');
      if (!mimeFor(name)) return send(res, 415, { error: 'Send a PDF, PNG, JPG or WEBP' });
      const bytes = await readBody(req, MAX_UPLOAD);
      enqueue({ name, bytes, source: 'upload' });
      return send(res, 202, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/poll') {
      const [boxR, mailR] = await Promise.all([pollBox().catch((e) => ({ error: e.message })), pollInbox().catch((e) => ({ error: e.message }))]);
      return send(res, 200, { ...boxR, found: (boxR.found || 0) + (mailR.found || 0), mail: mailR });
    }
    if (req.method === 'GET' && p === '/api/brief/preview') { const b = await composeBrief(); return send(res, 200, b.html, 'text/html; charset=utf-8'); }
    if (req.method === 'POST' && p === '/api/brief/send') return send(res, 200, await sendBrief());
    if (req.method === 'POST' && p === '/api/settings') {
      const body = JSON.parse((await readBody(req, 4096)).toString() || '{}');
      if (body.ownerEmail !== undefined) {
        if (body.ownerEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.ownerEmail)) return send(res, 400, { error: 'That email address does not look right' });
        store.setSetting('ownerEmail', body.ownerEmail);
      }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/inbox') {
      if (!(await mail.isConnected())) return send(res, 200, { connected: false });
      return send(res, 200, { connected: true, ...(await mail.ensureInbox()) });
    }

    if (req.method === 'GET' && p === '/api/audit') return send(res, 200, auditKeys());

    if (req.method === 'GET' && p === '/api/lab') return send(res, 200, store.attackStats());
    if (req.method === 'POST' && p === '/api/lab/attack') {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString() || '{}');
      return send(res, 200, await runAttack({ text: body.text, assumeFooled: !!body.assumeFooled }));
    }

    const ex = p.match(/^\/api\/doc\/([a-f0-9]+)\/explain$/);
    if (req.method === 'GET' && ex) {
      const lang = url.searchParams.get('lang') || 'en';
      if (!LANGUAGES[lang]) return send(res, 400, { error: 'Unsupported language' });
      return send(res, 200, await explainDocument(ex[1], lang));
    }
    if (req.method === 'GET' && p === '/api/languages') return send(res, 200, LANGUAGES);
    if (req.method === 'POST' && p === '/api/memory/rebuild') {
      const docs = store.getState().documents.filter((d) => d.status === 'done');
      for (const d of docs) await remember(d);
      return send(res, 200, { remembered: docs.filter((d) => !d.hostile).length });
    }

    if (req.method === 'POST' && p === '/api/ask') {
      const body = JSON.parse((await readBody(req, 8 * 1024)).toString() || '{}');
      return send(res, 200, await askQuestion(body.q));
    }
    if (req.method === 'POST' && p === '/api/voice') {
      const audio = await readBody(req, 5 * 1024 * 1024);
      return send(res, 200, await transcribe(audio, req.headers['content-type']));
    }

    const paid = p.match(/^\/api\/doc\/([a-f0-9]+)\/paid$/);
    if (req.method === 'POST' && paid) {
      const doc = store.getState().documents.find((d) => d.id === paid[1]);
      if (!doc) return send(res, 404, { error: 'not found' });
      const body = JSON.parse((await readBody(req, 1024)).toString() || '{}');
      store.upsertDocument({ ...doc, paid: body.paid !== false });
      store.log('note', `${doc.title || doc.name} marked as ${body.paid !== false ? 'done' : 'not done'}`, { docId: doc.id });
      return send(res, 200, { ok: true });
    }

    const retry = p.match(/^\/api\/doc\/([a-f0-9]+)\/retry$/);
    if (req.method === 'POST' && retry) {
      const doc = store.getState().documents.find((d) => d.id === retry[1]);
      if (!doc || doc.status !== 'error') return send(res, 409, { error: 'Only failed documents can be retried' });
      const bytes = fs.readFileSync(path.join(store.UPLOADS, `${doc.id}${doc.ext}`));
      store.removeDocument(doc.id);
      enqueue({ name: doc.name, bytes, source: doc.source, boxFileId: doc.boxFileId });
      return send(res, 202, { ok: true });
    }

    const m = p.match(/^\/api\/doc\/([a-f0-9]+)\/(file|text|thumb)$/);
    if (req.method === 'GET' && m) {
      const doc = store.getState().documents.find((d) => d.id === m[1]);
      if (!doc) return send(res, 404, { error: 'not found' });
      if (m[2] === 'text') return send(res, 200, { text: doc.text || '' });
      if (m[2] === 'thumb') {
        const t = path.join(store.UPLOADS, `${doc.id}.thumb.png`);
        if (fs.existsSync(t)) {
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' });
          return fs.createReadStream(t).pipe(res);
        }
        if (doc.mime === 'application/pdf') return send(res, 404, { error: 'no preview' });
      }
      const f = path.join(store.UPLOADS, `${doc.id}${doc.ext}`);
      res.writeHead(200, { 'content-type': doc.mime || 'application/octet-stream', 'cache-control': 'private, max-age=3600' });
      return fs.createReadStream(f).on('error', () => res.end()).pipe(res);
    }

    if (req.method === 'POST' && p === '/api/reset' && process.env.PAPERELF_ALLOW_RESET) { store.reset(); return send(res, 200, { ok: true }); }

    if (req.method === 'GET' && p === `/cal/${CAL_TOKEN}/paperelf.ics`) {
      return send(res, 200, buildIcs(store.getState().documents.filter((d) => !d.hostile)), 'text/calendar; charset=utf-8');
    }

    if (req.method === 'GET') return serveStatic(req, res);
    return send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    return send(res, e.status || 500, { error: e.message });
  }
}

// A personal elf being claimed: forget everything copied from the template, take on the owner.
function applyClaim({ owner, ownerEmail }) {
  store.reset();
  try { for (const f of fs.readdirSync(store.UPLOADS)) fs.unlinkSync(path.join(store.UPLOADS, f)); } catch { /* empty */ }
  store.setSetting('owner', owner);
  store.setSetting('ownerEmail', ownerEmail);
  store.setSetting('boxRoot', `Paper Elf - ${owner}`.slice(0, 60));
  store.setSetting('claimedBy', ownerEmail);
  // A fresh secret calendar link: the one copied from the template must not work here.
  CAL_TOKEN = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(calTokenFile, CAL_TOKEN);
  store.log('note', `Hello ${owner}! I am your own elf, on my own private computer.`);
}

http.createServer(handle).listen(PORT, () => console.log(`Paper Elf (${ROLE}, ${NAME}) on :${PORT}`));

// Watch the Box inbox while awake.
const POLL_MS = Number(process.env.PAPERELF_POLL_MS || 20000);
if (!process.env.PAPERELF_MOCK) {
  setInterval(() => pollBox().catch((e) => store.log('error', `Box check failed: ${e.message}`)), POLL_MS);
  setInterval(() => pollInbox().catch(() => {}), POLL_MS * 3);
  setTimeout(() => pollBox().catch(() => {}), 2000);
}
