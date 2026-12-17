// Generates src/builtins-data.ts from the shared runtime-independent
// definitions in src/builtins.json (the mn112-builtins/1 SSOT). Run
// after re-vendoring builtins.json: node scripts/sync-builtins.mjs
import { readFileSync, writeFileSync } from "node:fs";

const url = new URL("../src/builtins.json", import.meta.url);
const data = JSON.parse(readFileSync(url, "utf8"));
const out = `// Generated from builtins.json (the shared mn112-builtins/1 SSOT) by
// scripts/sync-builtins.mjs — do not edit by hand.
export const BUILTINS_DATA = ${JSON.stringify(data, null, 2)};
`;
writeFileSync(new URL("../src/builtins-data.ts", import.meta.url), out);
