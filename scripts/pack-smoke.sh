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
tgz=$(npm pack --ignore-scripts --silent | tail -n 1)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cp "$tgz" scripts/smoke-cjs.cjs scripts/smoke-esm.mjs "$scratch/"
cd "$scratch"
npm init --yes >/dev/null
npm install --no-audit --no-fund --silent "./$tgz"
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
echo "pack smoke: OK"
