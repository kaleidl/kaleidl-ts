// Prints the CHANGELOG.md notes for one released version, for the GitHub
// Release bodies created by .github/workflows/release.yml and
// .github/workflows/release-notes.yml (kaleidl/kaleidl-ts#185).
//
//   node scripts/changelog-notes.mjs 0.1.35     # or v0.1.35
//   node scripts/changelog-notes.mjs 0.1.35 tag/CHANGELOG.md
//
// The section runs from its `## [<version>]` heading to the next `## [`
// heading (or the link-reference block at the end of the file). The
// heading itself is left out: the GitHub Release title carries the
// version. Missing or empty sections exit non-zero. Without a path the
// repository's own CHANGELOG.md is read.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const raw = process.argv[2] ?? "";
const version = raw.replace(/^v/, "");
if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("usage: node scripts/changelog-notes.mjs <version> [changelog-path]   (e.g. 0.1.35 or v0.1.35)");
  process.exit(2);
}
const changelog = process.argv[3]
  ? resolve(process.argv[3])
  : fileURLToPath(new URL("../CHANGELOG.md", import.meta.url));

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const heading = new RegExp("^## \\[" + escapeRegExp(version) + "\\](?:\\s|$)");
const linkRef = /^\[[^\]]+\]:\s+\S+/;

const lines = readFileSync(changelog, "utf8").split(/\r?\n/);
const start = lines.findIndex((line) => heading.test(line));
if (start === -1) {
  console.error("CHANGELOG.md has no section for version " + version);
  process.exit(1);
}

const end = lines.findIndex(
  (line, i) => i > start && (line.startsWith("## [") || linkRef.test(line)),
);
const section = lines.slice(start + 1, end === -1 ? lines.length : end);
while (section.length > 0 && section[0].trim() === "") section.shift();
while (section.length > 0 && section[section.length - 1].trim() === "") section.pop();

if (section.length === 0) {
  console.error("CHANGELOG.md section for version " + version + " is empty");
  process.exit(1);
}
process.stdout.write(section.join("\n") + "\n");
