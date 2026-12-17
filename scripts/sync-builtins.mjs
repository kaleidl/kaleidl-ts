// Generates src/builtins-data.ts from the shared runtime-independent
// definitions in src/builtins.json (the mn112-builtins/1 SSOT).
//
//   node scripts/sync-builtins.mjs           # regenerate
//   node scripts/sync-builtins.mjs --check   # fail if out of sync
import { readFileSync, writeFileSync } from "node:fs";

const jsonUrl = new URL("../src/builtins.json", import.meta.url);
const outUrl = new URL("../src/builtins-data.ts", import.meta.url);
const data = JSON.parse(readFileSync(jsonUrl, "utf8"));
const out = `// Generated from builtins.json (the shared mn112-builtins/1 SSOT) by
// scripts/sync-builtins.mjs — do not edit by hand.
export const BUILTINS_DATA = ${JSON.stringify(data, null, 2)};
`;

if (process.argv.includes("--check")) {
  let existing = "";
  try {
    existing = readFileSync(outUrl, "utf8");
  } catch {
    // treated as missing below
  }
  if (existing !== out) {
    console.error(
      "src/builtins-data.ts is out of sync with src/builtins.json — run node scripts/sync-builtins.mjs",
    );
    process.exit(1);
  }
  console.log("builtins-data.ts matches builtins.json");
} else {
  writeFileSync(outUrl, out);
}
