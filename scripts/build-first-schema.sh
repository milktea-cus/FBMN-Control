#!/usr/bin/env bash
set -euo pipefail
# args: application root (contains its locked node_modules), generated plan JSON.
app="$(realpath "$1")"
plan="$(realpath "$2")"
shared="$(cd "$(dirname "$0")" && pwd)"
out="$RUNNER_TEMP/fbmn-first-schema"
test ! -e "$out"
mkdir -p "$out"
stage="$(mktemp -d "$app/.fbmn-first-schema.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
cp "$shared/first-schema-core.mjs" "$shared/first-schema-boot.mjs" "$stage/"
# Parse and reserialize the plan, never inject unchecked source text.
node --input-type=module -e 'import{readFileSync,writeFileSync}from"node:fs"; const p=JSON.parse(readFileSync(process.argv[1],"utf8"));writeFileSync(process.argv[2],"export default "+JSON.stringify(p)+";\n")' "$plan" "$stage/plan.mjs"
bun build "$stage/first-schema-boot.mjs" --target=bun --outfile "$out/index.js"
test -s "$out/index.js"
# Real bundle starts with no credentials and must refuse before any connection.
if env -i PATH="$PATH" HOME="$RUNNER_TEMP" bun "$out/index.js" >"$RUNNER_TEMP/fbmn-first-schema-smoke.log" 2>&1; then
  echo "Unconfigured bootstrap unexpectedly ran"; exit 1
fi
grep -Fx 'FBMN_FIRST_SCHEMA_REFUSED' "$RUNNER_TEMP/fbmn-first-schema-smoke.log"
