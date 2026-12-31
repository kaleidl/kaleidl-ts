#!/usr/bin/env bash
# Hosted API worker tests (kaleidl/kaleidl-ts#127): plain Node, no
# network and no wrangler. Runs from the repository root (the root
# `npm ci` provides tsx).
#
# The wasm-backed tests find the core package at $KALEIDL_WASM_PKG, else
# the repo's wasm/ artifact, else the sibling kaleidl-rs/wasm/pkg. With
# no package at any of them those tests skip; the routing, OpenAPI and
# error-envelope tests still run.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node --experimental-strip-types --import tsx worker/test/api.test.ts
