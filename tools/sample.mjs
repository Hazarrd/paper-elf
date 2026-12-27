import sharp from 'sharp';
const [,, file, ...pts] = process.argv;
const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
for (const p of pts) {
  const [name, xs, ys] = p.split(':'); const x = +xs, y = +ys;
  // average a 3x3 patch
  let r=0,g=0,b=0,n=0;
  for (let dy=-1; dy<=1; dy++) for (let dx=-1; dx<=1; dx++) { const i=((y+dy)*info.width+(x+dx))*3; r+=data[i]; g+=data[i+1]; b+=data[i+2]; n++; }
  const hex = '#' + [r,g,b].map(v=>Math.round(v/n).toString(16).padStart(2,'0')).join('');
  console.log(name.padEnd(16), hex);
}
