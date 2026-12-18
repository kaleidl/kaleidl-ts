// Build gate: the sealed parsanol `lml` artifact must travel byte-exact
// through the build. The wasm runtime self-verifies the raw-byte seal
// at load, so any transformed copy would fail loudly there — this check
// makes the same failure loud at build time instead.
import { readFileSync } from "node:fs";

const SEAL = "372daf421d08a663a0e987578ef1c80b8b0f44b7553a119aa27f568b7f89c583";
const dist = new URL("../dist/", import.meta.url);

for (const name of ["lml-artifact.js", "lml-artifact.cjs"]) {
  const text = readFileSync(new URL(name, dist), "utf-8");
  if (!text.includes(SEAL)) {
    console.error(`check-artifact: dist/${name} lost the sealed checksum substring`);
    process.exit(1);
  }
}

const lml = await import(new URL("lml.js", dist).href);
if (!lml.LML_ARTIFACT.includes(SEAL) || lml.LML_ARTIFACT_CHECKSUM !== `sha256:${SEAL}`) {
  console.error("check-artifact: the built artifact string no longer matches its seal");
  process.exit(1);
}
console.log("check-artifact: dist carries the sealed lml artifact byte-exact");
