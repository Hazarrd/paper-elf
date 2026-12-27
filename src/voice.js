// Hold-to-talk: the browser records a short clip, Deepgram turns it into text through the
// Sprites gateway (no key on the machine), and the text goes to Ask the elf.
import { connectorBase } from './gateway.js';

export async function transcribe(bytes, mime) {
  const dg = await connectorBase('deepgram');
  if (!dg) throw Object.assign(new Error('Voice needs the Deepgram connector'), { status: 503 });
  const res = await fetch(`${dg.base}/v1/listen?model=nova-3&language=multi&smart_format=true`, {
    method: 'POST',
    headers: { 'content-type': mime || 'audio/webm' },
    body: bytes,
    signal: AbortSignal.timeout(30000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Deepgram ${res.status}: ${j.err_msg || j.message || ''}`), { status: 502 });
  const alt = j.results?.channels?.[0]?.alternatives?.[0];
  return { text: (alt?.transcript || '').trim(), confidence: alt?.confidence ?? null };
}
