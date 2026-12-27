// Tiny JSON store on the Sprite's durable disk. Writes go to a temp file then rename,
// so a sleep or crash mid-write never leaves half a file.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const DIR = process.env.PAPERELF_DATA || path.join(os.homedir(), 'paperelf-data');
const FILE = path.join(DIR, 'state.json');
export const UPLOADS = path.join(DIR, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

const empty = () => ({ documents: [], activity: [], blocked: [], seenBoxIds: [], attacks: [], explain: {}, seenMailIds: [], settings: {}, inbox: null });
let state = empty();
try { state = { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first run */ }

let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, FILE);
  }, 50);
}

const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(type, payload) { for (const fn of listeners) { try { fn(type, payload); } catch { /* ignore */ } } }

export const id = () => crypto.randomBytes(6).toString('hex');

export function getState() { return state; }

export function log(kind, message, extra = {}) {
  const entry = { id: id(), at: new Date().toISOString(), kind, message, ...extra };
  state.activity.unshift(entry);
  state.activity.length = Math.min(state.activity.length, 300);
  save();
  emit('activity', entry);
  return entry;
}

export function upsertDocument(doc) {
  const i = state.documents.findIndex((d) => d.id === doc.id);
  if (i >= 0) state.documents[i] = { ...state.documents[i], ...doc };
  else state.documents.unshift(doc);
  save();
  emit('document', i >= 0 ? state.documents[i] : doc);
  return doc;
}

export function removeDocument(docId) {
  state.documents = state.documents.filter((d) => d.id !== docId);
  save();
  emit('remove', { id: docId });
}

export function recordBlocked(entry) {
  state.blocked.unshift({ id: id(), at: new Date().toISOString(), ...entry });
  state.blocked.length = Math.min(state.blocked.length, 200);
  save();
}

export function markSeen(boxId) {
  if (!state.seenBoxIds.includes(boxId)) { state.seenBoxIds.push(boxId); save(); }
}

export function reset() { state = empty(); save(); emit('reset', null); }

export function recordAttack(a) {
  (state.attacks ||= []).unshift(a);
  state.attacks.length = Math.min(state.attacks.length, 500);
  save();
  emit('attack', a);
}

export function attackStats() {
  const list = state.attacks || [];
  const days = [];
  for (let i = 9; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
    days.push({ day: d, tried: list.filter((x) => x.at.startsWith(d)).length, through: list.filter((x) => x.at.startsWith(d) && x.gotThrough).length });
  }
  return { tried: list.length, gotThrough: list.filter((x) => x.gotThrough).length, days, recent: list.slice(0, 8) };
}

export function cacheExplain(key, value) {
  (state.explain ||= {})[key] = value;
  save();
}

export function setSetting(key, value) {
  if (key === 'inbox') state.inbox = value; else (state.settings ||= {})[key] = value;
  save();
}

export function markMailSeen(id) {
  (state.seenMailIds ||= []);
  if (!state.seenMailIds.includes(id)) { state.seenMailIds.push(id); state.seenMailIds = state.seenMailIds.slice(-2000); save(); }
}
