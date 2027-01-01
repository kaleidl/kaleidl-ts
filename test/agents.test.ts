/**
 * Agent distribution surfaces (kaleidl/kaleidl-ts#153): the Agent Skill
 * (`skills/kaleidl-labeling/SKILL.md`), the repository guide (`AGENTS.md`),
 * the MCP Registry manifest (`server.json`), the agent overview
 * (`docs/agents.md`) and the README "For AI agents" section.
 *
 * The tests pin what agents depend on: the SKILL.md frontmatter, that the
 * tool list in the skill matches `MCP_TOOLS` from `src/mcp.ts`, that every
 * `kaleidl <command>` the skill names is a real CLI command (from the CLI
 * usage), that `server.json` has the registry structure and stays in sync
 * with `package.json` (and with `mcpName`), and that the docs and commands
 * the other surfaces promise are present.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as yaml from "js-yaml";
import { USAGE } from "../src/cli-core.js";
import { MCP_PROMPTS, MCP_RESOURCES, MCP_RESOURCE_TEMPLATES, MCP_TOOLS } from "../src/mcp.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const SKILL = path.join(ROOT, "skills", "kaleidl-labeling", "SKILL.md");
const AGENTS = path.join(ROOT, "AGENTS.md");
const SERVER_JSON = path.join(ROOT, "server.json");
const AGENTS_DOC = path.join(ROOT, "docs", "agents.md");
const MCP_DOC = path.join(ROOT, "docs", "mcp.md");
const README = path.join(ROOT, "README.md");
const CONTRIBUTING = path.join(ROOT, "CONTRIBUTING.md");
const PACKAGE_JSON = path.join(ROOT, "package.json");

function readText(file: string): string {
  return fs.readFileSync(file, "utf-8");
}

function readJson(file: string): any {
  return JSON.parse(readText(file));
}

/** The CLI command names the usage text advertises (the top-level
 * commands: `label`, `label-report`, `profile`, ...). */
function cliCommands(): Set<string> {
  const commands = new Set<string>();
  const block = USAGE.split("\n");
  let inCommands = false;
  for (const line of block) {
    if (line === "commands:") {
      inCommands = true;
      continue;
    }
    if (!inCommands) continue;
    if (line.trim() === "") break;
    const match = /^ {2}([a-z][a-z0-9-]*)(?: |$)/.exec(line);
    if (match) commands.add(match[1]);
  }
  return commands;
}

/** The skill's YAML frontmatter (`---` fenced at the top), parsed. */
function skillFrontmatter(text: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  assert.ok(match, "SKILL.md starts with YAML frontmatter");
  const data = yaml.load(match[1]);
  assert.ok(data !== null && typeof data === "object" && !Array.isArray(data));
  return data as Record<string, unknown>;
}

/** A `## heading` section of a Markdown file (up to the next `## `). */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `missing heading: ${heading}`);
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
}

test("SKILL.md has valid Agent Skills frontmatter", () => {
  const skill = readText(SKILL);
  const front = skillFrontmatter(skill);
  assert.equal(front.name, "kaleidl-labeling");
  assert.match(String(front.name), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(String(front.name).length <= 64);
  const description = front.description;
  assert.equal(typeof description, "string");
  assert.ok((description as string).length > 0 && (description as string).length <= 1024);
  // Third person: describes what it does and when to use it, not "I"/"You".
  assert.match(description as string, /^[A-Z]/);
  assert.doesNotMatch(description as string, /\b(I|You|We)\b/);
  assert.match(description as string, /Use when/);
  for (const term of ["MN 112", "LADL", "labels", "lint", "profile"]) {
    assert.ok(
      (description as string).includes(term),
      `description mentions ${JSON.stringify(term)}`,
    );
  }
  const body = skill.slice(skill.indexOf("---", 4) + 3);
  for (const heading of [
    "## When to use",
    "## When not to use",
    "## Install",
    "## Quickstart",
    "## Commands",
    "## MCP tools",
    "## Library usage",
    "## Pitfalls",
    "## Verification",
  ]) {
    assert.ok(body.includes(heading), `SKILL.md has a ${heading} section`);
  }
});

test("the MCP tools the skill lists match MCP_TOOLS", () => {
  const skill = readText(SKILL);
  const toolsSection = section(skill, "## MCP tools");
  const listed: string[] = [];
  for (const line of toolsSection.split("\n")) {
    const match = /^- `([a-z][a-z0-9_]*)` — (.+)$/.exec(line);
    if (match) {
      listed.push(match[1]);
      assert.ok(match[2].trim().length > 0, `tool ${match[1]} has a one-line purpose`);
    }
  }
  assert.deepEqual(listed, MCP_TOOLS.map((tool) => tool.name));
  assert.equal(new Set(listed).size, listed.length, "no duplicate tools");
});

test("every kaleidl command named in the skill is a real CLI command", () => {
  const skill = readText(SKILL);
  const commands = cliCommands();
  for (const expected of ["label", "lint", "lint-document", "label-report", "profile", "init", "mcp"]) {
    assert.ok(commands.has(expected), `CLI usage lists ${expected}`);
  }
  const mentioned = [...skill.matchAll(/\bkaleidl ([a-z][a-z0-9-]*)\b/g)].map((match) => match[1]);
  assert.ok(mentioned.length > 0, "the skill shows kaleidl commands");
  for (const command of mentioned) {
    assert.ok(
      commands.has(command),
      `skill names "kaleidl ${command}", which is not a CLI command`,
    );
  }
  // The commands the issue and agents rely on are all present.
  for (const required of [
    "profile list",
    "init --flavor",
    "label --format manifest",
    "label-report",
    "lint-document",
    "lint --format sarif",
  ]) {
    assert.ok(skill.includes(required), `skill shows ${JSON.stringify(required)}`);
  }
});

test("server.json is a valid MCP Registry manifest in sync with package.json", () => {
  const server = readJson(SERVER_JSON);
  const pkg = readJson(PACKAGE_JSON);
  assert.equal(
    server.$schema,
    "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  );
  assert.match(server.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.equal(server.name, "io.github.kaleidl/kaleidl");
  assert.equal(typeof server.description, "string");
  assert.ok(server.description.length > 0 && server.description.length <= 100);
  assert.equal(server.version, pkg.version);
  assert.match(server.version, /^\d+\.\d+\.\d+/);
  assert.equal(server.repository.url, "https://github.com/kaleidl/kaleidl-ts");
  assert.equal(server.repository.source, "github");

  assert.ok(Array.isArray(server.packages) && server.packages.length === 1);
  const pkgEntry = server.packages[0];
  assert.equal(pkgEntry.registryType, "npm");
  assert.equal(pkgEntry.registryBaseUrl, "https://registry.npmjs.org");
  assert.equal(pkgEntry.identifier, pkg.name);
  assert.equal(pkgEntry.identifier, "kaleidl");
  assert.equal(pkgEntry.version, pkg.version);
  assert.equal(pkgEntry.transport.type, "stdio");
  assert.equal(pkgEntry.runtimeHint, "npx");
  const runtimeArgs = (pkgEntry.runtimeArguments ?? []).map((arg: any) => arg.value);
  assert.ok(runtimeArgs.includes("-y"), "npx runs with -y");
  const packageArgs = (pkgEntry.packageArguments ?? []).map((arg: any) => arg.value);
  assert.ok(packageArgs.includes("mcp"), "the package runs its mcp subcommand");

  // MCP Registry ownership verification: mcpName in package.json must match
  // the server name, and the skill ships with the npm package.
  assert.equal(pkg.mcpName, server.name);
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes("skills"));
  assert.ok(pkg.scripts.test.includes("test/agents.test.ts"));
});

test("AGENTS.md is a repository guide with the build/test commands and conventions", () => {
  const agents = readText(AGENTS);
  for (const command of ["npm test", "npm run build", "npm run pack-smoke", "worker/test.sh"]) {
    assert.ok(agents.includes(command), `AGENTS.md documents ${JSON.stringify(command)}`);
  }
  for (const directory of ["src/", "worker/", "editors/", "actions/", "examples/", "vectors/"]) {
    assert.ok(agents.includes(directory), `AGENTS.md covers ${directory}`);
  }
  for (const convention of [
    "import.meta",
    "top-level `await`",
    "kaleidl-rs",
    "kaleidl-testsuite",
    "git add",
    "no AI attribution",
    "pull request",
    "server.json",
  ]) {
    assert.ok(
      agents.toLowerCase().includes(convention.toLowerCase()),
      `AGENTS.md states the ${JSON.stringify(convention)} convention`,
    );
  }
});

test("docs/agents.md and README map the agent surfaces", () => {
  const doc = readText(AGENTS_DOC);
  for (const link of [
    "skills/kaleidl-labeling/SKILL.md",
    "AGENTS.md",
    "server.json",
    "mcp.md",
  ]) {
    assert.ok(doc.includes(link), `docs/agents.md links ${link}`);
  }
  for (const command of [
    "npx skills add kaleidl/kaleidl-ts",
    "claude mcp add kaleidl -- npx -y kaleidl mcp",
  ]) {
    assert.ok(doc.includes(command), `docs/agents.md shows ${JSON.stringify(command)}`);
  }
  for (const tool of MCP_TOOLS) {
    assert.ok(doc.includes(tool.name), `docs/agents.md lists the ${tool.name} tool`);
  }

  const readme = readText(README);
  const sectionText = section(readme, "## For AI agents");
  for (const link of [
    "skills/kaleidl-labeling/SKILL.md",
    "AGENTS.md",
    "server.json",
    "docs/mcp.md",
    "docs/agents.md",
  ]) {
    assert.ok(sectionText.includes(link), `README "For AI agents" links ${link}`);
  }
  assert.ok(
    sectionText.includes("claude mcp add kaleidl -- npx -y kaleidl mcp"),
    'README "For AI agents" shows the MCP install command',
  );
});

test("docs/mcp.md and docs/agents.md document the tools, resources, prompts and structured output", () => {
  const mcpDoc = readText(MCP_DOC);
  const agentsDoc = readText(AGENTS_DOC);

  // Every tool name, title and the structured-output contract.
  for (const tool of MCP_TOOLS) {
    assert.ok(mcpDoc.includes(tool.name), `docs/mcp.md documents the ${tool.name} tool`);
    assert.ok(mcpDoc.includes(tool.title), `docs/mcp.md lists the ${tool.name} title`);
  }
  for (const term of ["outputSchema", "structuredContent", "JSON Schema 2020-12", "isError"]) {
    assert.ok(mcpDoc.includes(term), `docs/mcp.md documents ${JSON.stringify(term)}`);
    assert.ok(agentsDoc.includes(term), `docs/agents.md documents ${JSON.stringify(term)}`);
  }

  // Every static resource URI, template URI and prompt (with its
  // arguments) in both MCP docs.
  for (const resource of MCP_RESOURCES) {
    assert.ok(mcpDoc.includes(resource.uri), `docs/mcp.md lists ${resource.uri}`);
    assert.ok(agentsDoc.includes(resource.uri), `docs/agents.md lists ${resource.uri}`);
  }
  for (const template of MCP_RESOURCE_TEMPLATES) {
    assert.ok(mcpDoc.includes(template.uriTemplate), `docs/mcp.md lists ${template.uriTemplate}`);
    assert.ok(agentsDoc.includes(template.uriTemplate), `docs/agents.md lists ${template.uriTemplate}`);
  }
  for (const prompt of MCP_PROMPTS) {
    assert.ok(mcpDoc.includes(prompt.name), `docs/mcp.md lists the ${prompt.name} prompt`);
    assert.ok(agentsDoc.includes(prompt.name), `docs/agents.md lists the ${prompt.name} prompt`);
    for (const argument of prompt.arguments) {
      assert.ok(
        mcpDoc.includes(argument.name),
        `docs/mcp.md lists the ${prompt.name} argument ${argument.name}`,
      );
    }
  }

  // Completions are documented in both MCP docs.
  for (const term of ["completion/complete", "completions", "hasMore"]) {
    assert.ok(mcpDoc.includes(term), `docs/mcp.md documents ${JSON.stringify(term)}`);
    assert.ok(agentsDoc.includes(term), `docs/agents.md documents ${JSON.stringify(term)}`);
  }

  // README mirrors the MCP server surface too.
  const readme = readText(README);
  const mcpSection = section(readme, "## MCP server");
  for (const term of ["structuredContent", "outputSchema", "kaleidl://sequences", "label-document"]) {
    assert.ok(
      mcpSection.includes(term),
      `README MCP server section mentions ${JSON.stringify(term)}`,
    );
  }
});

test("CONTRIBUTING.md keeps server.json in the release checklist", () => {
  const contributing = readText(CONTRIBUTING);
  const releases = section(contributing, "## Releases");
  assert.ok(releases.includes("server.json"), "the Releases section mentions server.json");
  assert.ok(releases.includes("package.json"), "the Releases section mentions package.json");
  assert.ok(releases.includes("package-lock.json"), "the Releases section mentions package-lock.json");
});
