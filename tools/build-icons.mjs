// Bundle the Lucide SVGs in public/icons into one JS map so icons inherit currentColor.
import fs from 'node:fs';
const dir = new URL('../public/icons/', import.meta.url);
const map = {};
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.svg')) continue;
  const svg = fs.readFileSync(new URL(f, dir), 'utf8');
  map[f.replace('.svg', '')] = svg.replace(/<!--.*?-->/s, '').match(/<svg[^>]*>([\s\S]*)<\/svg>/)[1].replace(/\s+/g, ' ').trim();
}
fs.writeFileSync(new URL('../public/icons.js', import.meta.url), `// Lucide icons (ISC licence), bundled by tools/build-icons.mjs\nexport const ICONS = ${JSON.stringify(map, null, 0)};\n`);
console.log(Object.keys(map).length, 'icons');
