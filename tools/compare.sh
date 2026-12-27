#!/usr/bin/env bash
# Screenshot the running dev server at 1600x900 and stack it under reference D.
# usage: tools/compare.sh [hash] [out-name]
set -e
HASH="${1:-inbox}"; OUT="${2:-compare-D}"
DESIGN="$(cd "$(dirname "$0")/../../design" && pwd)"
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
timeout 40 "$EDGE" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1600,900 --virtual-time-budget=3500 \
  --screenshot="$(cygpath -w "$DESIGN")/build-$OUT.png" "http://localhost:18080/?still#$HASH" 2>/dev/null || true
cd "$(dirname "$0")/.."
node -e "
const sharp=require('sharp');(async()=>{const d=process.argv[1];const a=await sharp(d+'/paperelf-D.png').resize(1600,900).toBuffer();const b=await sharp(d+'/build-'+process.argv[2]+'.png').resize(1600,900).toBuffer();
await sharp({create:{width:1600,height:1820,channels:3,background:'#000'}}).composite([{input:a,left:0,top:0},{input:b,left:0,top:920}]).png().toFile(d+'/'+process.argv[2]+'.png');console.log(d+'/'+process.argv[2]+'.png')})()" "$DESIGN" "$OUT"
