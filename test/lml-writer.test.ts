/**
 * LML serialization: profileToLml writes a loaded profile back to the
 * canonical LML realization, and the output parses back to the same
 * instance data — from either realization, for every vector profile.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { loadProfile, profileToLml } from "../src/index.js";
import { loadLml } from "../src/node.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const PROFILES = path.join(ROOT, "vectors", "profiles");

function instanceRecords(profile: { instances: Record<string, any> }) {
  const out: Record<string, any> = {};
  for (const name of Object.keys(profile.instances).sort()) {
    const instance = profile.instances[name];
    out[name] = { name: instance.name, type: instance.type, properties: instance.properties };
  }
  return out;
}

test("profileToLml emits canonical headers, ref:(Name) references and inline blocks", () => {
  const profile = loadProfile(
    fs.readFileSync(path.join(PROFILES, "gb_2020_label_style.yaml"), "utf-8"),
  );
  const text = profileToLml(profile);
  assert.match(text, /^instance GB2020LabelStyle < LabelStyle \{/);
  assert.match(text, /sequence = ref:\(DecimalNumericSequence\)/);
  const iso = loadProfile(
    fs.readFileSync(path.join(PROFILES, "iso_iec_label_style.yaml"), "utf-8"),
  );
  const isoText = profileToLml(iso);
  assert.match(isoText, /condition = \{ type = "element_count_gt" threshold = 1 \}/);
  assert.match(isoText, /template = \[ref:\(NoteSingleLabelTemplate\), ref:\(NoteMultipleLabelTemplate\)\]/);
  assert.match(isoText, /definition \{\n/);
});

for (const name of fs.readdirSync(PROFILES).filter((f) => f.endsWith(".yaml")).sort()) {
  const base = name.replace(/\.yaml$/, "");
  test(`${base}: YAML -> LML -> Profile keeps the instance data`, async () => {
    const yamlProfile = loadProfile(
      fs.readFileSync(path.join(PROFILES, `${base}.yaml`), "utf-8"),
    );
    const lml = profileToLml(yamlProfile);
    const reparsed = await loadLml(lml);
    assert.deepStrictEqual(instanceRecords(reparsed), instanceRecords(yamlProfile));
    assert.strictEqual(profileToLml(reparsed), lml, "serialization is deterministic");
  });

  test(`${base}: LML -> Profile -> LML keeps the instance data`, async () => {
    const lmlProfile = await loadLml(
      fs.readFileSync(path.join(PROFILES, `${base}.lml`), "utf-8"),
    );
    const lml = profileToLml(lmlProfile);
    const reparsed = await loadLml(lml);
    assert.deepStrictEqual(instanceRecords(reparsed), instanceRecords(lmlProfile));
  });
}
