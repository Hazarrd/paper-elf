// Model access through Sprites connectors. The Sprite holds no key.
// Order: Claude (linked billing, cheap Haiku) first, then Gemini Flash models as backup.
// PAPERELF_MOCK=1 runs a local stand-in for development.
import { connectorBase } from './gateway.js';

const CLAUDE_MODEL = process.env.PAPERELF_CLAUDE_MODEL || 'claude-haiku-5-5';
const GEMINI_MODELS = (process.env.PAPERELF_GEMINI_MODELS || 'gemini-3.5-flash,gemini-flash-lite-latest,gemini-flash-latest').split(',');
const TIMEOUT_MS = Number(process.env.PAPERELF_MODEL_TIMEOUT_MS || 60000);
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504, 529]);

export let lastModelUsed = null;

export async function activeModel() {
  if (process.env.PAPERELF_MOCK) return { provider: 'mock', model: 'mock' };
  const claude = await connectorBase('claude', 'anthropic');
  if (claude) return { provider: claude.provider, model: lastModelUsed?.startsWith('gemini') ? lastModelUsed : CLAUDE_MODEL, base: claude.base };
  const gemini = await connectorBase('gemini');
  if (gemini) return { provider: 'gemini', model: lastModelUsed || GEMINI_MODELS[0], base: gemini.base };
  return null;
}

function mediaPart(file, provider) {
  if (file.mime === 'text/plain') {
    const text = file.bytes.toString('utf8');
    if (provider === 'gemini') return { text: `--- DOCUMENT START ---\n${text}\n--- DOCUMENT END ---` };
    return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: text } };
  }
  const b64 = file.bytes.toString('base64');
  if (provider === 'gemini') return { inline_data: { mime_type: file.mime, data: b64 } };
  if (file.mime === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: file.mime, data: b64 } };
  return { type: 'image', source: { type: 'base64', media_type: file.mime, data: b64 } };
}

async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, json };
}

async function callClaude(base, { system, prompt, file }) {
  const r = await post(`${base}/v1/messages`, {
    model: CLAUDE_MODEL, max_tokens: 2500, system, // newer Claude models reject `temperature`
    messages: [{ role: 'user', content: [mediaPart(file, 'claude'), { type: 'text', text: prompt }] }],
  }, { 'anthropic-version': '2023-06-01' });
  if (!r.ok) throw Object.assign(new Error(`Claude ${r.status}: ${r.json.error?.message || JSON.stringify(r.json).slice(0, 200)}`), { status: r.status });
  lastModelUsed = CLAUDE_MODEL;
  return (r.json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

async function callGemini(base, model, { system, prompt, file }) {
  const r = await post(`${base}/v1beta/models/${model}:generateContent`, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [mediaPart(file, 'gemini'), { text: prompt }] }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json' },
  });
  if (!r.ok) throw Object.assign(new Error(`Gemini ${r.status} (${model}): ${r.json.error?.message || JSON.stringify(r.json).slice(0, 200)}`), { status: r.status });
  lastModelUsed = model;
  return r.json.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || '').join('') || '';
}

// Sends one document plus instructions; returns the model's text.
export async function readDocument(req) {
  if (process.env.PAPERELF_MOCK) return (await import('./mock.js')).mockRead(req.file);

  const attempts = [];
  const claude = await connectorBase('claude', 'anthropic');
  if (claude) attempts.push(() => callClaude(claude.base, req));
  const gemini = await connectorBase('gemini');
  if (gemini) for (const m of GEMINI_MODELS) attempts.push(() => callGemini(gemini.base, m, req));
  if (!attempts.length) throw new Error('No model connector (Claude or Gemini) is granted to this Sprite');

  let last;
  for (const run of attempts) {
    for (let i = 0; i < 2; i++) {
      try {
        return await run();
      } catch (e) {
        last = e;
        console.error(`[model] ${e.message}`);
        const retry = e.name === 'TimeoutError' || RETRYABLE.has(e.status);
        if (!retry) break; // e.g. 404 model retired, 400 bad request: move to the next model
        if (i === 0) await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }
  throw last;
}

// A second kind of call: instructions plus an optional document, used by explain/ask/brief.
export async function complete({ system, prompt, file, maxTokens = 2000 }) {
  // Newer models think before answering and that counts against max_tokens: never go too low.
  maxTokens = Math.max(maxTokens, 1500);
  if (process.env.PAPERELF_MOCK) return '{}';
  const claude = await connectorBase('claude', 'anthropic');
  const gemini = await connectorBase('gemini');
  const errors = [];
  if (claude) {
    try {
      const content = file ? [mediaPart(file, 'claude'), { type: 'text', text: prompt }] : prompt;
      const r = await post(`${claude.base}/v1/messages`, { model: CLAUDE_MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }, { 'anthropic-version': '2023-06-01' });
      if (r.ok) { lastModelUsed = CLAUDE_MODEL; return (r.json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''); }
      errors.push(`Claude ${r.status}`);
    } catch (e) { errors.push(e.message); }
  }
  if (gemini) {
    for (const m of GEMINI_MODELS) {
      try {
        const parts = file ? [mediaPart(file, 'gemini'), { text: prompt }] : [{ text: prompt }];
        const r = await post(`${gemini.base}/v1beta/models/${m}:generateContent`, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json' } });
        if (r.ok) { lastModelUsed = m; return r.json.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || '').join('') || ''; }
        errors.push(`Gemini ${r.status} ${m}`);
      } catch (e) { errors.push(e.message); }
    }
  }
  console.error('[model] complete failed:', errors.join('; '));
  throw new Error(errors.join('; ') || 'No model connector');
}
