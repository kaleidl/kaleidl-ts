// Build gate: the sealed parsanol `lml` artifact must travel byte-exact
// through the build. The wasm runtime self-verifies the raw-byte seal
// at load, so any transformed copy would fail loudly there — this check
// makes the same failure loud at build time instead.
import { readFileSync } from "node:fs";

const SEAL = "2be6267c036caef844bb7abb7dd4f3d38613a9126647a1eb8c4b8cca4cfe2d4e";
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
