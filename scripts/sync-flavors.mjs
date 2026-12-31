// Generates src/flavors-data.ts from data/flavors.json, the
// Metanorma flavor profile catalogue (kaleidl-flavors/1) synced
// from kaleidl/kaleidl-testsuite.
//
//   node scripts/sync-flavors.mjs           # regenerate
//   node scripts/sync-flavors.mjs --check   # fail if out of sync
import { readFileSync, writeFileSync } from "node:fs";

const jsonUrl = new URL("../data/flavors.json", import.meta.url);
const outUrl = new URL("../src/flavors-data.ts", import.meta.url);
const data = JSON.parse(readFileSync(jsonUrl, "utf8"));
if (data.schema !== "kaleidl-flavors/1") {
  console.error(
    `data/flavors.json: unsupported schema ${JSON.stringify(data.schema)} (expected kaleidl-flavors/1)`,
  );
  process.exit(1);
}
const out = `// Generated from data/flavors.json (the kaleidl-flavors/1 Metanorma
// flavor profile catalogue, synced from kaleidl/kaleidl-testsuite)
// by scripts/sync-flavors.mjs — do not edit by hand.
export const FLAVORS_DATA = ${JSON.stringify(data, null, 2)};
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
      "src/flavors-data.ts is out of sync with data/flavors.json — run node scripts/sync-flavors.mjs",
    );
    process.exit(1);
  }
  console.log("flavors-data.ts matches data/flavors.json");
} else {
  writeFileSync(outUrl, out);
}
