#!/usr/bin/env bash
# Deploy Paper Elf to the front door and every personal elf, then restart their services.
# Data lives outside the code folder (~/paperelf-data), so deploys never touch anyone's papers.
# usage: tools/deploy.sh [sprite ...]   (default: paperelf paperelf-u-1 paperelf-u-2)
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/.."
F="${FLYCTL:-/c/Users/HP/.fly/bin/flyctl.exe}"
ORG="${ORG:-personal}"
SPRITES=("${@:-paperelf paperelf-u-1 paperelf-u-2}")
[ $# -eq 0 ] && SPRITES=(paperelf paperelf-u-1 paperelf-u-2)

node --test test/*.test.js >/dev/null
T="$(cygpath -u "${TEMP:-/tmp}")/paperelf.tgz"
tar --force-local --exclude=node_modules --exclude='samples/src' -czf "$T" package.json src public test samples
for s in "${SPRITES[@]}"; do
  "$F" sprites file push -o "$ORG" -s "$s" --parents "$(cygpath -w "$T")" /home/sprite/upload/paperelf.tgz >/dev/null 2>&1
  "$F" sprites exec -o "$ORG" -s "$s" -- sh -lc 'mkdir -p ~/paper-elf && cd ~/paper-elf && sudo tar -xzf ~/upload/paperelf.tgz && sudo chown -R sprite:sprite ~/paper-elf && sprite-env services restart http >/dev/null && echo "$(hostname): deployed"' 2>&1 | tail -1
done
