/**
 * Release tagging and notes (kaleidl/kaleidl-ts#185):
 * `scripts/changelog-notes.mjs` extracts a version's CHANGELOG.md section
 * for the GitHub Release body, the `release` workflow tags the release
 * commit `v<version>` and creates the Release after `npm publish` and
 * the attestations, and `release-notes` backfills the Release for an
 * existing tag without triggering `on: release` workflows.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import * as yaml from "js-yaml";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const SCRIPT = path.join(ROOT, "scripts", "changelog-notes.mjs");
const CHANGELOG = path.join(ROOT, "CHANGELOG.md");
const WORKFLOWS = path.join(ROOT, ".github", "workflows");
const RELEASE = path.join(WORKFLOWS, "release.yml");
const RELEASE_NOTES = path.join(WORKFLOWS, "release-notes.yml");

function notes(version: string, changelog?: string) {
  const args = [SCRIPT, version, ...(changelog ? [changelog] : [])];
  return spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf-8" });
}

test("changelog-notes.mjs prints a version's CHANGELOG section without its heading", () => {
  const result = notes("0.1.35");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^### Added\n/);
  assert.match(result.stdout, /Signed release attestations/);
  assert.doesNotMatch(result.stdout, /^## \[/m, "the section heading is not part of the notes");
  assert.doesNotMatch(result.stdout, /\[0\.1\.34\]/, "the next version's section is excluded");
  assert.match(result.stdout, /\n$/, "ends with a newline");
  assert.equal(notes("v0.1.35").stdout, result.stdout, "accepts the v-prefixed tag form");
  assert.equal(
    notes("0.1.35", "CHANGELOG.md").stdout,
    result.stdout,
    "reads an explicit changelog path (the tag's tree)",
  );
});

test("changelog-notes.mjs covers every version in CHANGELOG.md and rejects missing ones", () => {
  const headings = [...fs.readFileSync(CHANGELOG, "utf-8").matchAll(/^## \[([^\]]+)\]/gm)].map((m) => m[1]);
  assert.ok(headings.includes("0.1.35"));
  for (const version of headings) {
    const result = notes(version);
    assert.equal(result.status, 0, `${version}: ${result.stderr}`);
    assert.ok(result.stdout.trim().length > 0, `${version} has notes`);
    assert.doesNotMatch(result.stdout, /^## \[/m, `${version} notes exclude other headings`);
  }
  const missing = notes("9.9.9");
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /no section for version 9\.9\.9/);
  assert.notEqual(notes("not-a-version").status, 0);
});

/** Parsed workflow YAML (js-yaml: YAML 1.2 core schema, `on` stays a string). */
function workflow(file: string): any {
  return yaml.load(fs.readFileSync(file, "utf-8"));
}

/** Assert every remote `uses:` is pinned to a 40-hex commit SHA. */
function assertPinned(steps: any[]): void {
  for (const step of steps) {
    if (typeof step.uses === "string" && !step.uses.startsWith("./")) {
      assert.match(step.uses, /^[^@]+@[0-9a-f]{40}$/, `pinned action: ${step.uses}`);
    }
  }
}

test("the release workflow tags and creates the GitHub Release after npm publish and attestations", () => {
  const wf = workflow(RELEASE);
  assert.deepEqual(Object.keys(wf.on), ["workflow_dispatch"]);
  const job = wf.jobs.publish;
  assert.equal(job.permissions.contents, "write", "may push the tag and create the Release");
  assert.equal(job.permissions["id-token"], "write");
  assert.equal(job.permissions.attestations, "write");
  assert.equal(job.permissions["artifact-metadata"], "write");

  const steps: any[] = job.steps;
  const publishAt = steps.findIndex((s) => s.run === "npm publish");
  let attestAt = -1;
  let releaseAt = -1;
  steps.forEach((s, i) => {
    if (typeof s.uses === "string" && s.uses.startsWith("actions/attest@")) attestAt = i;
    if (
      s.env?.GH_TOKEN === "${{ github.token }}" &&
      typeof s.run === "string" &&
      s.run.includes("gh release create")
    ) {
      releaseAt = i;
    }
  });
  assert.ok(publishAt >= 0, "publishes to npm");
  assert.ok(attestAt > publishAt, "attests after npm publish");
  assert.ok(releaseAt > attestAt, "tags and creates the Release after publish and attestations");

  const run = steps[releaseAt].run as string;
  assert.match(run, /version=\$\(node -p "require\('\.\/package\.json'\)\.version"\)/);
  assert.match(run, /git tag -a "\$tag"/, "annotated tag");
  assert.match(run, /git push origin "\$tag"/, "pushes the tag");
  assert.match(run, /gh release create "\$tag" --verify-tag --title "\$tag"/);
  assert.match(run, /scripts\/changelog-notes\.mjs "\$version"/, "notes from the CHANGELOG section");
  assert.match(run, /--notes-file "\$RUNNER_TEMP\/release-notes\.md"/);
  assertPinned(steps);
});

test("the release-notes workflow backfills a GitHub Release for an existing tag", () => {
  const wf = workflow(RELEASE_NOTES);
  assert.deepEqual(Object.keys(wf.on), ["workflow_dispatch"], "dispatchable by hand only");
  assert.equal(wf.on.workflow_dispatch.inputs.tag.required, true);
  const job = wf.jobs.release;
  assert.equal(job.permissions.contents, "write", "may create the Release");

  const steps: any[] = job.steps;
  const checkouts = steps.filter((s) => typeof s.uses === "string" && s.uses.startsWith("actions/checkout@"));
  assert.equal(checkouts.length, 2, "the workflow ref supplies the script, the tag the CHANGELOG");
  assert.equal(checkouts[0].with, undefined, "checks out the workflow's own ref at the root");
  assert.equal(checkouts[1].with.ref, "${{ inputs.tag }}");
  assert.equal(checkouts[1].with.path, "tag");
  const validate = steps.find((s) => typeof s.run === "string" && s.run.includes("Version mismatch"));
  assert.ok(validate, "validates the tag");
  assert.match(validate.run, /require\('\.\/tag\/package\.json'\)\.version/);
  const create = steps.find((s) => typeof s.run === "string" && s.run.includes("gh release create"));
  assert.ok(create, "creates the GitHub Release");
  assert.equal(
    create.env.GH_TOKEN,
    "${{ github.token }}",
    "GITHUB_TOKEN keeps on: release workflows from chain-triggering",
  );
  assert.match(create.run, /scripts\/changelog-notes\.mjs "\$version" tag\/CHANGELOG\.md/);
  assert.match(create.run, /gh release create "\$TAG" --verify-tag --title "\$TAG"/);
  assert.ok(!steps.some((s) => typeof s.run === "string" && /npm publish|git push/.test(s.run)), "publishes nothing");
  assertPinned(steps);
  // The only trigger is workflow_dispatch: neither this workflow nor the
  // GITHUB_TOKEN-created release fires the `on: release` workflows.
  assert.equal(wf.on.release, undefined);
  assert.equal(wf.on.push, undefined);
});
