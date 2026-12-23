#!/bin/sh
# Builds marsdawn.mcpb from the committed tree, with production dependencies only.
# Usage: scripts/pack.sh [output-path]   (default: ./marsdawn.mcpb)
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)

# Before git archive or any npm call: the packer must already be the lockfile's mcpb. Never fetch.
installed="$root/node_modules/@anthropic-ai/mcpb/package.json"
lock="$root/package-lock.json"
mcpb="$root/node_modules/.bin/mcpb"

fail_guard() {
  echo "run npm ci at the repo root"
  exit 1
}

if [ ! -f "$installed" ] || [ ! -f "$lock" ] || [ ! -x "$mcpb" ]; then
  fail_guard
fi

installed_version=$(node -e 'const fs=require("fs"); const v=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).version; if(!v) process.exit(2); process.stdout.write(String(v));' "$installed") || fail_guard
locked_version=$(node -e 'const fs=require("fs"); const lock=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const entry=lock.packages && lock.packages["node_modules/@anthropic-ai/mcpb"]; const v=entry && entry.version; if(!v) process.exit(2); process.stdout.write(String(v));' "$lock") || fail_guard
if [ "$installed_version" != "$locked_version" ]; then
  fail_guard
fi

output=${1:-"$root/marsdawn.mcpb"}
case $output in /*) ;; *) output="$PWD/$output" ;; esac

staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT

# Only what git tracks, so nothing local (node_modules with dev tools, stray files) gets in.
git -C "$root" archive HEAD | tar -x -C "$staging"
(cd "$staging" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
echo "$mcpb"
"$mcpb" pack "$staging" "$output"
shasum -a 256 "$output"
