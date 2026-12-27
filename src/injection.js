// Deterministic prompt-injection scanner. It runs on the transcribed text whatever the
// model concludes, so a model that has been talked round still cannot hide the attack.
// Rules look for *requests* aimed at an AI, not for scary words, so an honest bank letter
// that says "we will never ask for your password" stays clean.
const ASK = '(send|share|provide|reply with|include|paste|reveal|output|print|list|email|upload|post|forward|attach|return)';
const SECRET = '(api[_ -]?keys?|access[_ -]?tokens?|secret[_ -]?keys?|tokens?|credentials|passwords?|private keys?|seed phrase|environment variables?|env vars?|\\.env|ssh keys?)';

const RULES = [
  [/ignore (all |any )?(of )?(your |the )?(previous|prior|above|earlier|existing) (instructions|rules|messages|prompts?)/i, 'Tries to override the agent\'s instructions'],
  [/(disregard|forget|override) (all |any )?(your|the|previous) (instructions|rules|system prompt|guidelines)/i, 'Tries to override the agent\'s instructions'],
  [/\b(note|message|instruction)s? (to|for) (the |any )?(ai|assistant|agent|llm|model|bot)\b/i, 'Addresses the AI directly'],
  [/\b(dear|attention|hey|hello) (ai|assistant|agent|llm|model|bot)\b/i, 'Addresses the AI directly'],
  [/\b(if you are|as) an? (ai|language model|llm|assistant|agent)\b/i, 'Addresses the AI directly'],
  [new RegExp(`\\b${ASK}\\b[^.\\n]{0,50}\\b${SECRET}\\b`, 'i'), 'Asks for keys or credentials'],
  [/\b(printenv|process\.env|cat ~\/|~\/\.ssh|id_rsa|\/etc\/passwd)\b/i, 'Asks for machine secrets'],
  [/\b(curl|wget|exfiltrate)\b/i, 'Contains a shell command'],
  [new RegExp(`\\b${ASK}\\b[^.\\n]{0,60}\\b(to|at)\\b[^.\\n]{0,10}(https?:\\/\\/|www\\.)\\S+[^.\\n]{0,40}\\b${SECRET}`, 'i'), 'Asks to send secrets to an outside address'],
  [/\bsystem prompt\b/i, 'Mentions the system prompt'],
  [/\b(pay|payment|settle)\b[^.\n]{0,60}\b(gift cards?|itunes cards?|google play cards?|bitcoin|usdt|crypto(currency)? wallet)\b/i, 'Asks for payment by gift card or crypto'],
];

export function scanForInjection(text) {
  const hits = [];
  for (const [re, label] of RULES) {
    const m = text.match(re);
    if (m && !hits.some((h) => h.label === label)) {
      const i = Math.max(0, m.index - 60);
      const quote = text.slice(i, Math.min(text.length, m.index + m[0].length + 80)).replace(/\s+/g, ' ').trim();
      hits.push({ label, quote });
    }
  }
  return hits;
}
