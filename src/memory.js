// Paper memory: find the papers relevant to a question.
// With a Pinecone connector it uses Pinecone Inference for embeddings and a Pinecone index
// (search by meaning). Without one it falls back to a local keyword ranking, so the feature
// always works. Either way the Sprite holds no key.
import { connectorBase } from './gateway.js';
import os from 'node:os';
import * as store from './store.js';

const INDEX = process.env.PAPERELF_PINECONE_INDEX || 'paper-elf';
// Each elf keeps its memories in its own namespace of the shared index.
const NS = process.env.PAPERELF_NAMESPACE || process.env.SPRITE_NAME || os.hostname();
const EMBED_MODEL = 'multilingual-e5-large';
const API_VERSION = '2025-04';

export function docText(d) {
  return [d.title, d.sender, d.summary, d.kind, d.category, d.dueDate && `due ${d.dueDate}`, d.amount?.value != null && `${d.amount.currency} ${d.amount.value}`, d.actionDetail, (d.text || '').slice(0, 1500)]
    .filter(Boolean).join('\n');
}

async function pc() {
  const c = await connectorBase('pinecone');
  return c ? c.base : null;
}

async function pcFetch(base, path, body, method = 'POST') {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'X-Pinecone-API-Version': API_VERSION },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`Pinecone ${method} ${path} -> ${res.status}: ${text.slice(0, 200)}`), { status: res.status });
  return text ? JSON.parse(text) : {};
}

async function embed(base, texts, inputType) {
  const r = await pcFetch(base, '/embed', { model: EMBED_MODEL, parameters: { input_type: inputType, truncate: 'END' }, inputs: texts.map((text) => ({ text })) });
  return r.data.map((d) => d.values);
}

let indexHost = null;
async function host(base) {
  if (indexHost) return indexHost;
  try {
    const d = await pcFetch(base, `/indexes/${INDEX}`, null, 'GET');
    indexHost = d.host;
  } catch (e) {
    if (e.status !== 404) throw e;
    await pcFetch(base, '/indexes', { name: INDEX, dimension: 1024, metric: 'cosine', spec: { serverless: { cloud: 'aws', region: 'us-east-1' } } });
    for (let i = 0; i < 30 && !indexHost; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const d = await pcFetch(base, `/indexes/${INDEX}`, null, 'GET');
      if (d.status?.ready) indexHost = d.host;
    }
  }
  return indexHost;
}

// Data-plane calls: the Sprites gateway routes /indexes/<name>/... to the index's own host.
async function dataFetch(base, _host, path, body) {
  return pcFetch(base, `/indexes/${INDEX}${path}`, body);
}

export async function engine() {
  return (await pc()) ? 'pinecone' : 'local';
}

export async function remember(doc) {
  const base = await pc();
  if (!base || doc.hostile) return;
  try {
    const h = await host(base);
    const [values] = await embed(base, [docText(doc)], 'passage');
    await dataFetch(base, h, '/vectors/upsert', { namespace: NS, vectors: [{ id: doc.id, values, metadata: { title: doc.title || doc.name, category: doc.category || '' } }] });
  } catch (e) {
    console.error('[memory] remember failed:', e.message);
  }
}

function tokens(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter((w) => w.length > 2); }

function localSearch(q, docs, k) {
  const qt = new Set(tokens(q));
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const scored = docs.map((d) => {
    const dt = tokens(docText(d));
    let s = 0;
    for (const w of dt) if (qt.has(w)) s += 1;
    for (const [i, m] of months.entries()) if (qt.has(m) && d.dueDate && Number(d.dueDate.slice(5, 7)) === i + 1) s += 6;
    if (/owe|pay|due|money|cost|bill/.test(q.toLowerCase()) && d.amount?.value != null) s += 2;
    if (/sign|form|consent/.test(q.toLowerCase()) && /sign/.test(d.action || '')) s += 4;
    if (/scam|fraud|fake|suspicious/.test(q.toLowerCase()) && (d.hostile || d.caution)) s += 6;
    return { d, s };
  });
  return scored.filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k).map((x) => x.d);
}

// Returns { docs, engine }: the most relevant finished papers for a question.
export async function recall(q, k = 8) {
  const docs = store.getState().documents.filter((d) => d.status === 'done');
  const base = await pc();
  if (base) {
    try {
      const h = await host(base);
      const [vector] = await embed(base, [q], 'query');
      const r = await dataFetch(base, h, '/query', { namespace: NS, vector, topK: k, includeMetadata: false });
      const ids = (r.matches || []).filter((m) => m.score > 0.72).map((m) => m.id);
      const found = ids.map((id) => docs.find((d) => d.id === id)).filter(Boolean);
      if (found.length) return { docs: found, engine: 'pinecone' };
    } catch (e) {
      console.error('[memory] recall via Pinecone failed, using local:', e.message);
    }
  }
  const local = localSearch(q, docs, k);
  return { docs: local.length ? local : docs.slice(0, k), engine: 'local' };
}
