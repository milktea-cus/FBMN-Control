#!/usr/bin/env bash
set -euo pipefail
app="$(realpath "$1")"
plan="$(realpath "$2")"
shared="$(cd "$(dirname "$0")" && pwd)"
instance="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).instance' "$plan")"
[[ "$instance" == "fbmn-control" || "$instance" == "fbmn-order" ]]
out="$RUNNER_TEMP/fbmn-production-api"
test ! -e "$out"
mkdir -p "$out/dist"
# Generate and compile using the project's existing Prisma 6 lockfile.
# Only reviewed server output and production dependencies are shipped.
DATABASE_URL=file:./build-only.db npm --prefix "$app" run db:generate
npm --prefix "$app" run build
cp "$app/package.json" "$app/package-lock.json" "$out/"
npm --prefix "$out" ci --omit=dev --ignore-scripts --no-audit --no-fund
mkdir -p "$out/node_modules/.prisma"
cp -R "$app/node_modules/.prisma/client" "$out/node_modules/.prisma/"
cp -R "$app/dist/src" "$out/dist/"
cp "$shared/first-schema-core.mjs" "$shared/production-api-boot.mjs" "$out/"
if [[ "$instance" == "fbmn-control" ]]; then
cp "$shared/production-control-config.mjs" "$shared/production-control-business.mjs" "$shared/production-control-business-boot.mjs" "$shared/production-resolver-storage.mjs" "$out/"
# Separate entrypoints; index.js remains the auth-only commissioning artifact.
# The resolver package can be deployed independently without the registry DB,
# Prisma dependencies, admin identity or Firebase credentials.
mkdir -p "$out/resolver"
cp "$out/dist/src/"{resolver,resolver-directory,http,validation}.js "$out/resolver/"
cp "$shared/production-resolver-storage.mjs" "$out/resolver/directory-config.mjs"
cp "$shared/production-resolver-config.mjs" "$out/resolver/config.mjs"
cp "$shared/production-resolver-boot.mjs" "$out/resolver/index.mjs"
printf '{"type":"commonjs","private":true}\n' > "$out/resolver/package.json"
node --experimental-sqlite "$shared/build-production-relay.mjs" "$out"
# Reuse the exact locked libSQL dependency closure, never Control/Prisma modules.
cp -R "$out/relay/node_modules" "$out/resolver/"
node --input-type=module -e 'import {readFileSync,writeFileSync} from "node:fs";const out=process.argv[1];for(const f of ["package.json","package-lock.json"]){const p=JSON.parse(readFileSync(out+"/relay/"+f,"utf8"));p.name="fbmn-resolver";if(p.packages)p.packages[""].name=p.name;writeFileSync(out+"/resolver/"+f,JSON.stringify(p)+"\n");}' "$out"
# Provisioning must prove every expected injected value before either role's
# normal entrypoint can touch a DB or FCM. This wrapper is part of the CI archive.
for role in resolver relay; do
 cp "$shared/platform-runtime-proof.mjs" "$out/$role/provision.mjs"
 cp "$shared/resolver-directory-proof.mjs" "$out/$role/"
 if env -i PATH="$PATH" HOME="$RUNNER_TEMP" bun "$out/$role/provision.mjs" >"$RUNNER_TEMP/fbmn-role-proof-smoke.log" 2>&1; then
  echo "Role without a configuration proof unexpectedly ran"; exit 1
 fi
 grep -Fx 'FBMN_ROLE_CONFIGURATION_REFUSED' "$RUNNER_TEMP/fbmn-role-proof-smoke.log"
done
cp "$shared/control-activation-boot.mjs" "$shared/resolver-directory-proof.mjs" "$out/"
fi
cp "$plan" "$out/plan.json"
# Keep the generated client/WASM/runtime package files intact; Bun runs this
# exact package directory. Do not bundle or copy environment files/databases.
mv "$out/production-api-boot.mjs" "$out/index.mjs"
printf 'import("./index.mjs").catch(()=>{console.error("FBMN_PRODUCTION_API_REFUSED");process.exit(1);});\n' > "$out/index.js"
# The real production entrypoint refuses missing credentials.
if env -i PATH="$PATH" HOME="$RUNNER_TEMP" bun "$out/index.js" >"$RUNNER_TEMP/fbmn-api-smoke.log" 2>&1; then
 echo "Unconfigured production API unexpectedly ran"; exit 1
fi
grep -Fx 'FBMN_PRODUCTION_API_REFUSED' "$RUNNER_TEMP/fbmn-api-smoke.log"
if [[ "$instance" == "fbmn-control" ]]; then
# These entrypoints must refuse incomplete or cross-role configuration.
for entry in production-control-business-boot.mjs resolver/index.mjs relay/index.mjs; do
 if env -i PATH="$PATH" HOME="$RUNNER_TEMP" bun "$out/$entry" >"$RUNNER_TEMP/fbmn-business-smoke.log" 2>&1; then
  echo "Unconfigured production role unexpectedly ran"; exit 1
 fi
 grep -Ex 'FBMN_CONTROL_BUSINESS_REFUSED|FBMN_RESOLVER_REFUSED|FBMN_RELAY_REFUSED' "$RUNNER_TEMP/fbmn-business-smoke.log"
done
fi
# Exercise precisely the shipped generated client and HTTP adapter with a
# temporary LOCAL database. This test file is not part of the deploy artifact.
cp "$shared/production-api-smoke.mjs" "$out/.smoke.mjs"
bun "$out/.smoke.mjs"
rm "$out/.smoke.mjs"

if [[ "$instance" == "fbmn-control" ]]; then
cp "$shared/production-business-smoke.mjs" "$out/.business-smoke.mjs"
bun "$out/.business-smoke.mjs"
rm "$out/.business-smoke.mjs"

# Exercise the separately deployable Relay with no ancestor Prisma package.
relaycheck="$(mktemp -d "$RUNNER_TEMP/fbmn-relay-smoke.XXXXXX")"
trap 'rm -rf "$relaycheck"' EXIT
cp -R "$out/relay/." "$relaycheck/"
cp "$shared/production-relay-smoke.mjs" "$relaycheck/.smoke.mjs"
bun "$relaycheck/.smoke.mjs"
rm -rf "$relaycheck"
trap - EXIT
fi
