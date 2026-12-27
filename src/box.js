// Box through the Sprites gateway (provider "box", upstream api.box.com).
import { connectorBase } from './gateway.js';
import * as store from './store.js';

// Each personal elf files under its own root folder in the shared demo Box.
const rootName = () => store.getState().settings?.boxRoot || 'Paper Elf';
const INBOX_NAME = 'Inbox';

async function base() {
  const c = await connectorBase('box');
  if (!c) throw new Error('No Box connector is granted to this Sprite');
  return c.base;
}

async function box(path, opts = {}) {
  const res = await fetch(`${await base()}${path}`, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Box ${opts.method || 'GET'} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

export async function isConnected() {
  try {
    return Boolean(await connectorBase('box'));
  } catch {
    return false;
  }
}

async function children(folderId) {
  const out = [];
  let offset = 0;
  for (;;) {
    const page = await box(`/2.0/folders/${folderId}/items?limit=1000&offset=${offset}&fields=id,type,name,size,modified_at,created_at`);
    out.push(...page.entries);
    offset += page.entries.length;
    if (offset >= page.total_count || page.entries.length === 0) return out;
  }
}

// Finds a child folder by name, creating it if missing.
export async function ensureFolder(parentId, name) {
  const found = (await children(parentId)).find((e) => e.type === 'folder' && e.name === name);
  if (found) return found.id;
  try {
    const f = await box('/2.0/folders', { method: 'POST', body: JSON.stringify({ name, parent: { id: parentId } }) });
    return f.id;
  } catch (e) {
    // 409: created concurrently; read it back.
    if (e.status === 409) {
      const again = (await children(parentId)).find((x) => x.type === 'folder' && x.name === name);
      if (again) return again.id;
    }
    throw e;
  }
}

export async function ensureLayout() {
  const rootId = await ensureFolder('0', rootName());
  const inboxId = await ensureFolder(rootId, INBOX_NAME);
  return { rootId, inboxId };
}

export async function listInbox() {
  const { inboxId } = await ensureLayout();
  return (await children(inboxId)).filter((e) => e.type === 'file');
}

export async function download(fileId) {
  const res = await fetch(`${await base()}/2.0/files/${fileId}/content`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Box download ${fileId} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Files a document into Paper Elf/<category>/<YYYY-MM> under a clean name.
// Fly's Box connector allows uploads but not move/rename/copy, so filing uploads a renamed
// copy; an original dropped in Paper Elf/Inbox stays there as the untouched source.
export async function fileAway(bytes, mime, category, month, newName) {
  const { rootId } = await ensureLayout();
  const catId = await ensureFolder(rootId, category);
  const monthId = await ensureFolder(catId, month);
  let name = newName;
  for (let i = 2; i < 20; i++) {
    try {
      const entry = await upload(monthId, name, bytes, mime);
      return { path: `/${rootName()}/${category}/${month}/${name}`, folderId: monthId, fileId: entry.id };
    } catch (e) {
      if (e.status !== 409) throw e;
      name = newName.replace(/(\.[^.]+)?$/, ` (${i})$1`);
    }
  }
  throw new Error('Could not find a free file name in Box');
}

// Upload new file content into a folder (gateway path /upload/files/content -> upload.box.com).
export async function upload(folderId, name, bytes, mime) {
  const form = new FormData();
  form.append('attributes', JSON.stringify({ name, parent: { id: folderId } }));
  form.append('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), name);
  const res = await fetch(`${await base()}/upload/files/content`, { method: 'POST', body: form });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`Box upload -> ${res.status}: ${text.slice(0, 200)}`), { status: res.status });
  return JSON.parse(text).entries[0];
}

export const paths = { get ROOT_NAME() { return rootName(); }, INBOX_NAME };
