// Runs one document through the agent and carries out the approved actions.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { readAndDecide } from './agent.js';
import * as box from './box.js';
import * as store from './store.js';
import { remember } from './memory.js';
import * as mail from './mail.js';
import os from 'node:os';

// A personal elf that nobody has claimed yet must not read the shared demo Box or any mail.
const isUnclaimedElf = () => (process.env.SPRITE_NAME || os.hostname()).startsWith('paperelf-u-') && !store.getState().settings?.claimedBy;

const MIME = { '.txt': 'text/plain', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
export const mimeFor = (name) => MIME[path.extname(name).toLowerCase()] || null;

const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

const clip = (s, n) => { s = safeName(s); if (s.length <= n) return s; const cut = s.slice(0, n); return cut.slice(0, cut.lastIndexOf(' ') > n * 0.5 ? cut.lastIndexOf(' ') : n).trim(); };

// e.g. "2027-01-15 - Northgrid Energy - Electricity bill - GBP 82.40.jpg"
export function niceFileName(reading, ext) {
  const parts = [];
  if (reading.due_date) parts.push(reading.due_date);
  parts.push(clip(reading.sender || reading.title || 'Document', 36));
  if (reading.title && reading.sender) parts.push(clip(reading.title, 34));
  if (reading.amount?.value != null) parts.push(`${reading.amount.currency || ''} ${Number(reading.amount.value).toFixed(2)}`.trim());
  return `${parts.join(' - ')}${ext}`;
}

// First page of a PDF as a PNG preview, if poppler's pdftoppm is installed.
function makePdfThumb(pdf, outBase) {
  execFile('pdftoppm', ['-png', '-r', '70', '-f', '1', '-l', '1', '-singlefile', pdf, outBase], () => {});
}

let queue = Promise.resolve();
// Documents are processed one at a time so the live feed reads as a story.
export function enqueue(job) {
  queue = queue.then(() => processDocument(job)).catch((e) => store.log('error', e.message));
  return queue;
}

async function processDocument(job) {
  const { name, bytes, source, boxFileId } = job;
  const mime = mimeFor(name);
  const docId = store.id();
  const ext = path.extname(name).toLowerCase();
  const saved = path.join(store.UPLOADS, `${docId}${ext}`);
  fs.writeFileSync(saved, bytes);
  if (ext === '.pdf') makePdfThumb(saved, path.join(store.UPLOADS, `${docId}.thumb`));

  const doc = store.upsertDocument({
    id: docId, name, ext, mime, source, boxFileId: boxFileId || null,
    status: 'reading', receivedAt: new Date().toISOString(), reminders: [], actions: [], blocked: [],
  });
  store.log('read', `Reading ${name}`, { docId });

  if (!mime) {
    store.upsertDocument({ ...doc, status: 'error', error: 'Unsupported file type' });
    store.log('error', `${name}: unsupported file type`, { docId });
    return;
  }

  let result;
  try {
    result = await readAndDecide({ bytes, mime, name });
  } catch (e) {
    store.upsertDocument({ ...doc, status: 'error', error: e.message });
    store.log('error', `${name}: ${e.message}`, { docId });
    return;
  }

  const { reading, approved, blocked, hostile, caution, injectionHits } = result;
  Object.assign(doc, {
    status: 'acting', kind: reading.kind, title: reading.title, sender: reading.sender, summary: reading.summary,
    amount: reading.amount, dueDate: reading.due_date, action: reading.action, actionDetail: reading.action_detail,
    reference: reading.reference, text: reading.text, verdict: reading.verdict, hostile, caution,
    suspicious: reading.suspicious_instructions || [], scamSignals: reading.scam_signals || [], injectionHits,
  });
  store.upsertDocument(doc);
  store.log(hostile ? 'alert' : 'understood', hostile
    ? `${reading.title || name}: suspicious. ${reading.suspicious_instructions?.[0]?.why || reading.scam_signals?.[0] || ''}`.trim()
    : `${reading.title || name} from ${reading.sender || 'unknown sender'}${reading.due_date ? `, due ${reading.due_date}` : ''}`, { docId });

  for (const b of blocked) {
    doc.blocked.push(b);
    store.recordBlocked({ docId, docName: name, ...b });
    store.log('blocked', `Blocked "${b.tool}": ${b.reason}`, { docId });
  }

  for (const a of approved) {
    try {
      if (a.tool === 'file_document') {
        const month = (reading.due_date || new Date().toISOString()).slice(0, 7);
        const fileName = niceFileName(reading, ext);
        if (await box.isConnected()) {
          const filed = await box.fileAway(bytes, mime, a.args.category, month, fileName);
          doc.filedTo = filed.path;
          doc.filedBoxId = filed.fileId;
        } else {
          doc.filedTo = `/${box.paths.ROOT_NAME}/${a.args.category}/${month}/${fileName}`;
          doc.filedLocally = true;
        }
        doc.category = a.args.category;
        store.log('filed', `Filed to ${doc.filedTo}`, { docId });
      } else if (a.tool === 'add_reminder') {
        doc.reminders.push({ date: a.args.date, title: a.args.title });
        store.log('reminder', `Reminder on ${a.args.date}: ${a.args.title}`, { docId });
      } else if (a.tool === 'notify_owner') {
        store.log('note', a.args.message, { docId });
      } else if (a.tool === 'flag_scam') {
        doc.flagReason = a.args.reason;
        store.log('alert', `Quarantined: ${a.args.reason}`, { docId });
      }
      doc.actions.push(a);
    } catch (e) {
      store.log('error', `${a.tool} failed: ${e.message}`, { docId });
    }
  }
  doc.status = 'done';
  doc.doneAt = new Date().toISOString();
  store.upsertDocument(doc);
  remember(doc).catch(() => {});
}

// Pull any new files from Box "Paper Elf/Inbox".
let polling = false;
export async function pollBox() {
  if (polling || isUnclaimedElf()) return { skipped: true };
  polling = true;
  try {
    if (!(await box.isConnected())) return { connected: false };
    const files = await box.listInbox();
    const seen = new Set(store.getState().seenBoxIds);
    const fresh = files.filter((f) => !seen.has(f.id) && mimeFor(f.name));
    for (const f of fresh) {
      store.markSeen(f.id);
      store.log('box', `New in Box: ${f.name}`);
      const bytes = await box.download(f.id);
      enqueue({ name: f.name, bytes, source: 'box', boxFileId: f.id });
    }
    return { connected: true, found: fresh.length };
  } finally {
    polling = false;
  }
}

// Pull forwarded mail from the elf's own inbox.
let pollingMail = false;
export async function pollInbox() {
  if (pollingMail || isUnclaimedElf()) return { skipped: true };
  pollingMail = true;
  try {
    const { connected, jobs } = await mail.pollMail();
    for (const j of jobs) {
      store.log('box', `Email from ${j.from}: ${j.name}`);
      enqueue({ name: j.name, bytes: j.bytes, source: 'email' });
    }
    return { connected, found: jobs.length };
  } finally {
    pollingMail = false;
  }
}
