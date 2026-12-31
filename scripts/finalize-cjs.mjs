// Post-CJS-build step: tsc emits dist/cjs/*.js whose internal requires
// still carry .js specifiers; the package ships dist/*.cjs + .d.cts.
// Rename every emitted file and rewrite the internal relative
// specifiers (./x.js -> ./x.cjs). The sealed lml artifact contains no
// such specifiers; scripts/check-artifact.mjs verifies the seal right
// after this runs.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);
const cjs = new URL("cjs/", dist);

// The CJS entry sources are node-cjs.ts and lsp-cjs.ts so their outputs
// can take the public ./node and ./lsp slots (node.cjs / node.d.cts,
// lsp.cjs / lsp.d.cts) next to the ESM node.js and lsp.js.
const RENAME = { "node-cjs": "node", "lsp-cjs": "lsp" };

for (const name of readdirSync(cjs)) {
  const stem = name.replace(/\.js$/, "").replace(/\.d\.ts$/, "");
  const target = (RENAME[stem] ?? stem) + (name.endsWith(".d.ts") ? ".d.cts" : ".cjs");
  const text = readFileSync(new URL(name, cjs), "utf-8");
  const rewritten = text.replace(/(\.\/)[A-Za-z0-9_-]+\.js/g, (m) => m.replace(/\.js$/, ".cjs"));
  writeFileSync(new URL(target, dist), rewritten);
}

rmSync(cjs, { recursive: true, force: true });
console.log("finalize-cjs: dist/*.cjs and dist/*.d.cts written");
