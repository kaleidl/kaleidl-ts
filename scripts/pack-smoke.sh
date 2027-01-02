#!/bin/sh
# Pack-and-smoke CI gate: npm pack (which builds via prepack), install
# the tarball in a scratch dir, and run a plain require() and a plain
# import() of both entry points. Packaging regressions must fail here,
# before any publish.
set -eu
cd "$(dirname "$0")/.."
# Build visibly (the finalize + artifact-seal gate output belongs in
# the log), then pack with the prepack build skipped — the tarball is
# exactly what this tree just produced.
npm run build
# Keep the npm pack status: piping straight into tail would mask a
# failing pack behind the pipeline's last command under `set -e`.
pack_out=$(npm pack --ignore-scripts --silent)
tgz=$(printf '%s\n' "$pack_out" | tail -n 1)
tgz_name=$(basename "$tgz")
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
# Install the packed tarball with `npm ci` from a generated lockfile:
# OpenSSF Scorecard Pinned-Dependencies accepts only `npm ci`
# (kaleidl/kaleidl-ts#199). The lock keeps the repo's production
# dependency entries (npm ci installs only what the lock lists), points
# the package entry at the packed tarball with its sha512 integrity,
# computed from the file itself.
integrity="sha512-$(openssl dgst -sha512 -binary "$tgz" | openssl base64 -A)"
node - "$tgz_name" "$integrity" "$scratch" <<'NODE'
const fs = require('fs');
const path = require('path');
const [tgzName, integrity, scratch] = process.argv.slice(2);
const pkg = require('./package.json');
const repoLock = require('./package-lock.json');
const name = pkg.name;
const root = {
  name: 'kaleidl-pack-smoke',
  version: '0.0.0',
  private: true,
  dependencies: { [name]: `file:${tgzName}` },
};
const packages = { '': root };
for (const [key, entry] of Object.entries(repoLock.packages)) {
  if (key === '' || entry.dev) continue;
  packages[key] = entry;
}
packages[`node_modules/${name}`] = {
  version: pkg.version,
  resolved: `file:${tgzName}`,
  integrity,
  license: pkg.license,
  dependencies: pkg.dependencies,
  bin: pkg.bin,
  engines: pkg.engines,
};
fs.writeFileSync(
  path.join(scratch, 'package.json'),
  JSON.stringify(root, null, 2) + '\n',
);
fs.writeFileSync(
  path.join(scratch, 'package-lock.json'),
  JSON.stringify({
    name: root.name,
    version: root.version,
    lockfileVersion: repoLock.lockfileVersion,
    requires: true,
    packages,
  }, null, 2) + '\n',
);
NODE
cp "$tgz" scripts/smoke-cjs.cjs scripts/smoke-esm.mjs "$scratch/"
cd "$scratch"
# Not --silent: a failed scratch install (registry/network hiccup) must
# print its error in the CI log instead of exiting 1 with no output.
npm ci --no-audit --no-fund
echo "== plain require() (CJS) =="
node smoke-cjs.cjs
echo "== plain import() (ESM) =="
node smoke-esm.mjs
# The packaged `kaleidl` bin (kaleidl/kaleidl-ts#109): version, validate
# and to-lml over a profile written next to the installed tarball.
cat > profile.yaml <<'YAML'
schema: mn112/1
instances:
- name: C
  type: LabelContext
  properties: { name: c }
YAML
echo "== bin: kaleidl version / validate / to-lml =="
./node_modules/.bin/kaleidl version | grep -q '^kaleidl '
./node_modules/.bin/kaleidl validate profile.yaml | grep -q '^ok'
./node_modules/.bin/kaleidl to-lml profile.yaml | grep -q '^instance C < LabelContext'
# The convention catalogue (kaleidl/kaleidl-ts#128): profile list and
# init write sources that the packaged loaders accept.
echo "== bin: kaleidl profile list / init =="
./node_modules/.bin/kaleidl profile list | grep -q '^ietf-rfc'
./node_modules/.bin/kaleidl profile list --json | grep -q '"markdown-docs"'
./node_modules/.bin/kaleidl init ietf-rfc --out convention.lml
./node_modules/.bin/kaleidl validate convention.lml | grep -q '^ok'
./node_modules/.bin/kaleidl init ietf-rfc --format yaml > convention.yaml
./node_modules/.bin/kaleidl validate convention.yaml | grep -q '^ok'
# The Metanorma flavor catalogue (kaleidl/kaleidl-ts#140):
# `profile list --flavors` and `init --flavor` over the packaged bin.
echo "== bin: kaleidl profile list --flavors / init --flavor =="
./node_modules/.bin/kaleidl profile list --flavors > flavors.txt
grep -q '^bipm' flavors.txt
grep -q '^wmo' flavors.txt
./node_modules/.bin/kaleidl profile list --flavors --json > flavors.json
grep -q '"oiml-cs"' flavors.json
./node_modules/.bin/kaleidl init --flavor bipm --out flavor.lml
./node_modules/.bin/kaleidl validate flavor.lml | grep -q '^ok'
./node_modules/.bin/kaleidl init --flavor bipm --format yaml > flavor.yaml
./node_modules/.bin/kaleidl validate flavor.yaml | grep -q '^ok'
# The packaged MCP stdio server (kaleidl/kaleidl-ts#126): ping, then
# validate the LML profile through the packaged grammar resolution.
echo "== bin: kaleidl mcp =="
./node_modules/.bin/kaleidl to-lml profile.yaml > profile.lml
profile_json=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync("profile.lml","utf8")))')
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"ping"}' \
  "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"validate_profile\",\"arguments\":{\"profile\":$profile_json}}}" \
  | ./node_modules/.bin/kaleidl mcp | grep -q 'instances'
echo "pack smoke: OK"
