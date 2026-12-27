// Getting reliable JSON out of a model: parse, repair the common slips, and if that still
// fails ask the model once to correct its own output.
import { complete } from './llm.js';

export function parseLoose(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Model returned no JSON');
  let s = text.slice(start, end + 1);
  try { return JSON.parse(s); } catch { /* try repairs */ }
  s = s
    .replace(/[\u201C\u201D]/g, '"')          // smart double quotes used as delimiters
    .replace(/,\s*([}\]])/g, '$1')            // trailing commas
    .replace(/[\u0000-\u0019]+/g, ' ');       // raw control characters inside strings
  return JSON.parse(s);
}

export async function completeJson(opts) {
  const raw = await complete(opts);
  try {
    return parseLoose(raw);
  } catch (e) {
    console.error('[model] bad JSON, asking for a correction:', e.message);
    const fixed = await complete({
      system: 'You repair JSON. Reply with the corrected JSON object only, keeping every value the same.',
      prompt: `This JSON fails to parse (${e.message}). Fix only the syntax (escape inner quotes, add missing commas):\n${raw.slice(0, 12000)}`,
      maxTokens: opts.maxTokens || 2000,
    });
    return parseLoose(fixed);
  }
}
