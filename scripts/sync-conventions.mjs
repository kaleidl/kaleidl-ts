// Generates src/conventions-data.ts from data/conventions.json, the
// shared convention profile catalogue (kaleidl-conventions/1) synced
// from kaleidl/kaleidl-testsuite.
//
//   node scripts/sync-conventions.mjs           # regenerate
//   node scripts/sync-conventions.mjs --check   # fail if out of sync
import { readFileSync, writeFileSync } from "node:fs";

const jsonUrl = new URL("../data/conventions.json", import.meta.url);
const outUrl = new URL("../src/conventions-data.ts", import.meta.url);
const data = JSON.parse(readFileSync(jsonUrl, "utf8"));
if (data.schema !== "kaleidl-conventions/1") {
  console.error(
    `data/conventions.json: unsupported schema ${JSON.stringify(data.schema)} (expected kaleidl-conventions/1)`,
  );
  process.exit(1);
}
const out = `// Generated from data/conventions.json (the kaleidl-conventions/1
// convention profile catalogue, synced from kaleidl/kaleidl-testsuite)
// by scripts/sync-conventions.mjs — do not edit by hand.
export const CONVENTIONS_DATA = ${JSON.stringify(data, null, 2)};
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
      "src/conventions-data.ts is out of sync with data/conventions.json — run node scripts/sync-conventions.mjs",
    );
    process.exit(1);
  }
  console.log("conventions-data.ts matches data/conventions.json");
} else {
  writeFileSync(outUrl, out);
}
