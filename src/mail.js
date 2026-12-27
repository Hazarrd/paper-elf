// The elf's own email address (AgentMail, through the Sprites gateway; no key on the machine).
//  - Intake: forward a bill or letter to the elf and its attachments are read like any upload.
//  - Outbox: the morning brief and sign-in codes are sent from the same address.
import { connectorBase } from './gateway.js';
import * as store from './store.js';

const MAX_ATTACHMENT = 15 * 1024 * 1024;

async function base() {
  const c = await connectorBase('agentmail');
  return c ? c.base : null;
}

async function am(path, opts = {}) {
  const b = await base();
  if (!b) throw Object.assign(new Error('Email needs the AgentMail connector'), { status: 503 });
  const res = await fetch(`${b}${path}`, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`AgentMail ${opts.method || 'GET'} ${path} -> ${res.status}: ${text.slice(0, 200)}`), { status: res.status });
  return text ? JSON.parse(text) : {};
}

export async function isConnected() { return Boolean(await base().catch(() => null)); }

// One inbox per elf, created on first use and remembered.
export async function ensureInbox() {
  const s = store.getState();
  if (s.inbox?.inbox_id) return s.inbox;
  const wanted = (process.env.PAPERELF_INBOX_NAME || `paperelf-${(process.env.SPRITE_NAME || 'elf').replace(/[^a-z0-9-]/gi, '').toLowerCase()}`).slice(0, 40);
  // Reuse this elf's address if it already exists (state can be reset, the inbox survives).
  const existing = await am('/v0/inboxes?limit=100').catch(() => ({ inboxes: [] }));
  let inbox = (existing.inboxes || []).find((i) => i.inbox_id.split('@')[0] === wanted);
  if (!inbox) {
    try {
      inbox = await am('/v0/inboxes', { method: 'POST', body: JSON.stringify({ username: wanted, display_name: 'Paper Elf' }) });
    } catch (e) {
      if (e.status === 403) throw Object.assign(new Error('The email plan has no free inbox left'), { status: 503 });
      if (e.status !== 409 && e.status !== 400) throw e;
      inbox = await am('/v0/inboxes', { method: 'POST', body: JSON.stringify({ display_name: 'Paper Elf' }) });
    }
  }
  store.setSetting('inbox', { inbox_id: inbox.inbox_id, email: inbox.email });
  store.log('box', `The elf has its own email address: ${inbox.email}`);
  return store.getState().inbox;
}

export async function send({ to, subject, text, html }) {
  const inbox = await ensureInbox();
  return am(`/v0/inboxes/${encodeURIComponent(inbox.inbox_id)}/messages/send`, { method: 'POST', body: JSON.stringify({ to, subject, text, html }) });
}

// Pull new mail; return attachments worth reading as { name, bytes, from, subject }.
export async function pollMail() {
  if (!(await isConnected())) return { connected: false, jobs: [] };
  const inbox = await ensureInbox();
  const list = await am(`/v0/inboxes/${encodeURIComponent(inbox.inbox_id)}/messages?limit=25`);
  const seen = new Set(store.getState().seenMailIds || []);
  const jobs = [];
  for (const m of list.messages || []) {
    if (seen.has(m.message_id)) continue;
    store.markMailSeen(m.message_id);
    const from = Array.isArray(m.from) ? m.from[0] : m.from;
    if (from && inbox.email && String(from).includes(inbox.email)) continue; // our own sent mail
    const full = await am(`/v0/inboxes/${encodeURIComponent(inbox.inbox_id)}/messages/${encodeURIComponent(m.message_id)}`);
    for (const a of full.attachments || []) {
      if (a.size > MAX_ATTACHMENT) continue;
      const meta = await am(`/v0/inboxes/${encodeURIComponent(inbox.inbox_id)}/messages/${encodeURIComponent(m.message_id)}/attachments/${encodeURIComponent(a.attachment_id)}`);
      const bin = await fetch(meta.download_url, { signal: AbortSignal.timeout(30000) });
      if (!bin.ok) continue;
      jobs.push({ name: a.filename || meta.filename || 'attachment', bytes: Buffer.from(await bin.arrayBuffer()), from, subject: full.subject });
    }
    // A forwarded email with no attachment is read as a text letter.
    if (!(full.attachments || []).length && (full.text || full.extracted_text)) {
      const body = `From: ${from}\nSubject: ${full.subject || ''}\n\n${full.extracted_text || full.text}`;
      jobs.push({ name: `${(full.subject || 'email').replace(/[^\w -]+/g, '').slice(0, 50) || 'email'}.txt`, bytes: Buffer.from(body, 'utf8'), from, subject: full.subject });
    }
  }
  return { connected: true, jobs };
}
