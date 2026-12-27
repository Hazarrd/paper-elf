// Cut an illustration out of a flat magenta (#FF00FF) background.
// Alpha comes from how magenta a pixel is; colour is un-mixed from the magenta so
// anti-aliased edges keep their true colour instead of a pink fringe. Then trims and resizes.
// usage: node tools/cutout.mjs in.png out.png [maxWidth]
import sharp from 'sharp';

const [, , input, output, maxW] = process.argv;
const { data, info } = await sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const out = Buffer.alloc(W * H * 4);
const LO = 70, HI = 190; // magenta-ness below LO = solid, above HI = background

let minX = W, minY = H, maxX = 0, maxY = 0;
for (let i = 0, j = 0; i < W * H; i++, j += 3) {
  const r = data[j], g = data[j + 1], b = data[j + 2];
  const m = Math.min(r, b) - g; // ~255 for pure magenta, ~0 for neutral colours
  let a = m <= LO ? 1 : m >= HI ? 0 : 1 - (m - LO) / (HI - LO);
  let R = r, G = g, B = b;
  if (a > 0 && a < 1) {
    // observed = a*fg + (1-a)*magenta  ->  fg = (observed - (1-a)*magenta) / a
    R = (r - (1 - a) * 255) / a;
    G = g / a;
    B = (b - (1 - a) * 255) / a;
  }
  if (a > 0) {
    // remove any remaining magenta cast
    const spill = Math.min(R, B) - G;
    if (spill > 0) { R -= spill * 0.6; B -= spill * 0.6; }
  }
  const k = i * 4;
  out[k] = Math.max(0, Math.min(255, R));
  out[k + 1] = Math.max(0, Math.min(255, G));
  out[k + 2] = Math.max(0, Math.min(255, B));
  out[k + 3] = Math.round(a * 255);
  if (a > 0.05) {
    const x = i % W, y = (i / W) | 0;
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
}

const pad = 4;
const left = Math.max(0, minX - pad), top = Math.max(0, minY - pad);
const w = Math.min(W - left, maxX - minX + 1 + pad * 2), h = Math.min(H - top, maxY - minY + 1 + pad * 2);
let img = sharp(out, { raw: { width: W, height: H, channels: 4 } }).extract({ left, top, width: w, height: h });
if (maxW) img = img.resize({ width: Math.min(Number(maxW), w) });
await img.png({ compressionLevel: 9 }).toFile(output.replace(/\.webp$/, '.png'));
if (output.endsWith('.webp')) {
  await sharp(output.replace(/\.webp$/, '.png')).webp({ quality: 90, alphaQuality: 100 }).toFile(output);
}
console.log(`${output}: ${w}x${h} from ${W}x${H}`);
