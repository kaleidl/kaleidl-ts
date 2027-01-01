/**
 * Agent distribution conformance (kaleidl/kaleidl-ts#163): pins the agent
 * distribution metadata to the single sources of truth and to what the npm
 * tarball actually carries.
 *
 * - `server.json` (the MCP Registry manifest) agrees with `package.json`:
 *   `version`, `name` = `mcpName`, `repository.url`, `websiteUrl`, and the npm
 *   stdio package entry (`registryType: npm`, `identifier` = the package name,
 *   `version`, `runtimeHint: npx`, `packageArguments` = `mcp`,
 *   `transport.type: stdio`). Its `$schema` is the pinned registry schema CI
 *   validates it against.
 * - `skills/kaleidl-labeling/SKILL.md` frontmatter is conformant Agent Skills
 *   metadata (`name` = the directory name, description <= 1024 chars, a
 *   string-to-string `metadata` map) with `metadata.version` synced to
 *   `package.json`.
 * - `package.json` `files` ships the skill and `server.json`, and the packed
 *   tarball list (`npm pack --dry-run --json`) carries both.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import * as yaml from "js-yaml";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const PACKAGE_JSON = path.join(ROOT, "package.json");
const SERVER_JSON = path.join(ROOT, "server.json");
const SKILL_DIR = path.join(ROOT, "skills", "kaleidl-labeling");
const SKILL = path.join(SKILL_DIR, "SKILL.md");
/** The pinned MCP Registry schema `server.json` declares and CI validates. */
const MCP_REGISTRY_SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

/** The skill's YAML frontmatter (`---` fenced at the top), parsed. */
function skillFrontmatter(file: string): Record<string, any> {
  const text = fs.readFileSync(file, "utf-8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  assert.ok(match, "SKILL.md starts with YAML frontmatter");
  const data = yaml.load(match[1]);
  assert.ok(data !== null && typeof data === "object" && !Array.isArray(data));
  return data as Record<string, any>;
}

/** The canonical repository URL derived from `package.json`'s `repository`
 * field (`github:owner/repo` shorthand or a `{ url }` object). */
function repositoryUrl(pkg: any): string {
  const repository = pkg.repository;
  const declared = typeof repository === "string" ? repository : repository?.url;
  assert.equal(typeof declared, "string", "package.json declares a repository");
  const github = /^github:([^/]+)\/(.+?)(?:\.git)?$/.exec(declared);
  if (github) return `https://github.com/${github[1]}/${github[2]}`;
  return declared.replace(/^git\+/, "").replace(/\.git$/, "");
}

test("server.json agrees with package.json", () => {
  const pkg = readJson(PACKAGE_JSON);
  const server = readJson(SERVER_JSON);

  assert.equal(server.$schema, MCP_REGISTRY_SCHEMA, "server.json declares the pinned MCP Registry schema");
  assert.equal(server.version, pkg.version, "server.json version matches package.json");
  assert.equal(server.name, pkg.mcpName, "server.json name matches package.json mcpName");
  assert.equal(server.repository.url, repositoryUrl(pkg), "server.json repository.url matches package.json repository");
  assert.equal(server.websiteUrl, pkg.homepage, "server.json websiteUrl matches package.json homepage");

  assert.ok(Array.isArray(server.packages) && server.packages.length === 1, "server.json declares one package entry");
  const entry = server.packages[0];
  assert.equal(entry.registryType, "npm");
  assert.equal(entry.identifier, pkg.name);
  assert.equal(entry.identifier, "kaleidl");
  assert.equal(entry.version, pkg.version);
  assert.equal(entry.runtimeHint, "npx");
  const packageArguments = (entry.packageArguments ?? []).map((arg: any) => arg.value);
  assert.deepEqual(packageArguments, ["mcp"], "the npm package entry runs the mcp subcommand");
  assert.equal(entry.transport.type, "stdio");
});

test("SKILL.md frontmatter is conformant and version-synced", () => {
  const pkg = readJson(PACKAGE_JSON);
  const front = skillFrontmatter(SKILL);
  const directory = path.basename(SKILL_DIR);

  assert.equal(front.name, directory, "skill name matches its directory name");
  assert.match(front.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.equal(typeof front.description, "string");
  assert.ok(front.description.length > 0 && front.description.length <= 1024, "description is at most 1024 chars");

  assert.ok(
    front.metadata !== null && typeof front.metadata === "object" && !Array.isArray(front.metadata),
    "SKILL.md frontmatter carries a metadata map",
  );
  for (const [key, value] of Object.entries(front.metadata)) {
    assert.equal(typeof value, "string", `metadata.${key} is a string`);
  }
  assert.equal(front.metadata.author, "Ribose Inc.");
  assert.equal(front.metadata.version, pkg.version, "metadata.version matches package.json");
});

test("package.json files ships the skill and the registry manifest", () => {
  const pkg = readJson(PACKAGE_JSON);
  assert.ok(Array.isArray(pkg.files), "package.json declares files");
  assert.ok(pkg.files.includes("skills"), "package.json files includes skills");
  assert.ok(pkg.files.includes("server.json"), "package.json files includes server.json");
  assert.ok(
    pkg.scripts.test.includes("test/agent-distribution.test.ts"),
    "npm test runs test/agent-distribution.test.ts",
  );
});

test("the packed tarball carries SKILL.md and server.json", () => {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const raw = execFileSync(npm, ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
    cwd: ROOT,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const packed = JSON.parse(raw);
  assert.ok(Array.isArray(packed) && packed.length === 1, "npm pack reports one tarball");
  const files: string[] = packed[0].files.map((file: any) => file.path);
  assert.ok(files.includes("skills/kaleidl-labeling/SKILL.md"), "the tarball carries skills/kaleidl-labeling/SKILL.md");
  assert.ok(files.includes("server.json"), "the tarball carries server.json");
});


test("the publish-mcp workflow publishes the manifest with GitHub OIDC", () => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "publish-mcp.yml"), "utf-8");
  assert.match(workflow, /workflow_dispatch:/, "dispatchable by hand");
  assert.match(workflow, /id-token:\s*write/, "requests the OIDC token");
  assert.match(workflow, /MCP_PUBLISHER_VERSION:\s*v[0-9.]+/, "pins the mcp-publisher release");
  assert.match(workflow, /cosign verify-blob/, "verifies the publisher download");
  assert.match(workflow, /mcp-publisher login github-oidc/, "authenticates with GitHub OIDC");
  assert.match(workflow, /mcp-publisher publish server\.json/, "publishes server.json");
});
