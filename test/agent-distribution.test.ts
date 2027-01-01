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
import * as http from "node:http";
import * as path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import * as yaml from "js-yaml";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const PACKAGE_JSON = path.join(ROOT, "package.json");
const SERVER_JSON = path.join(ROOT, "server.json");
const SKILL_DIR = path.join(ROOT, "skills", "kaleidl-labeling");
const SKILL = path.join(SKILL_DIR, "SKILL.md");
const WORKFLOWS = path.join(ROOT, ".github", "workflows");
const DEPLOY_WORKFLOW = path.join(WORKFLOWS, "deploy-worker.yml");
const VERIFY_LIVE = path.join(ROOT, "worker", "verify-live.sh");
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

  // The hosted Streamable HTTP endpoint is listed as a remote transport
  // alongside the npm stdio package.
  assert.deepEqual(server.remotes, [
    { type: "streamable-http", url: "https://api.kaleidl.org/mcp" },
  ]);

  // The server icon (the same value the Server Card and the site declare).
  assert.deepEqual(server.icons, [
    {
      src: "https://www.kaleidl.org/favicon.svg",
      sizes: ["any"],
      mimeType: "image/svg+xml",
    },
  ]);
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

/** The 40-hex commit a workflow pins as WASM_CORE_REF. */
function wasmCoreRef(file: string): string {
  const text = fs.readFileSync(file, "utf-8");
  const match = /^\s*WASM_CORE_REF:\s*"([0-9a-f]{40})"\s*$/m.exec(text);
  assert.ok(match, `${path.basename(file)} pins WASM_CORE_REF`);
  return match[1];
}

// The deploy workflow (kaleidl/kaleidl-ts#172, owner-gated deployment
// kaleidl/kaleidl-ts#164): the same wasm core pin and build as
// ci.yml/release.yml, the worker tests, a Wrangler deploy with both
// Cloudflare secrets, and the live verification script.
test("the deploy-worker workflow builds the pinned wasm core, deploys and verifies", () => {
  const workflow = fs.readFileSync(DEPLOY_WORKFLOW, "utf-8");
  assert.match(workflow, /^on:\n  workflow_dispatch:/m, "dispatchable by hand only");
  assert.doesNotMatch(workflow, /^\s*push:/m, "never deploys on push");
  assert.match(workflow, /^permissions:\n  contents: read$/m, "contents: read only");

  // The wasm core is built from the same commit ci.yml and release.yml pin.
  assert.equal(wasmCoreRef(DEPLOY_WORKFLOW), wasmCoreRef(path.join(WORKFLOWS, "ci.yml")));
  assert.equal(wasmCoreRef(DEPLOY_WORKFLOW), wasmCoreRef(path.join(WORKFLOWS, "release.yml")));
  assert.match(workflow, /repository: kaleidl\/kaleidl-rs/);
  assert.match(workflow, /ref: \$\{\{ env\.WASM_CORE_REF \}\}/);
  assert.match(workflow, /targets: wasm32-unknown-unknown/);
  assert.match(workflow, /cargo build --manifest-path wasm\/Cargo\.toml --release --target wasm32-unknown-unknown/);
  assert.match(workflow, /CARGO_PROFILE_RELEASE_OPT_LEVEL: z/);
  assert.match(workflow, /wasm-bindgen --target web --out-dir \.\.\/wasm/);
  assert.match(workflow, /binaryen-version_134\.a-x86_64-linux\.tar\.gz/);
  assert.match(workflow, /1d36402f83ccef82f7d53ed5cc4a1f55b73b4e9e141e469397cdcdc33d46f6dd {2}\/tmp\/\$tarball/);
  assert.match(workflow, /wasm-opt -Oz/);

  // The worker tests run against the built core, then Wrangler deploys
  // from worker/ with both Cloudflare secrets, then the live check runs.
  assert.match(workflow, /KALEIDL_WASM_PKG: \$\{\{ github\.workspace \}\}\/wasm/);
  assert.match(workflow, /run: bash worker\/test\.sh/);
  assert.match(workflow, /working-directory: worker/);
  assert.match(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(workflow, /secrets\.CLOUDFLARE_ACCOUNT_ID/);
  assert.match(workflow, /npx --yes "wrangler@\$\{WRANGLER_VERSION\}" deploy/);
  assert.match(workflow, /run: sh worker\/verify-live\.sh/);

  // A clear failure before the build when either secret is missing.
  assert.match(workflow, /\[ -z "\$\{CLOUDFLARE_API_TOKEN:-\}" \]/);
  assert.match(workflow, /\[ -z "\$\{CLOUDFLARE_ACCOUNT_ID:-\}" \]/);
  assert.match(workflow, /Missing repository secret\(s\):\$missing/);
  assert.match(workflow, /exit 1/);
});

test("worker/verify-live.sh is a POSIX shell script for the API contract", () => {
  const script = fs.readFileSync(VERIFY_LIVE, "utf-8");
  assert.match(script, /^#!\/bin\/sh\n/, "declares a POSIX sh shebang");
  assert.match(script, /https:\/\/api\.kaleidl\.org/, "defaults to the deployed API");
  assert.match(script, /--base/, "takes a --base URL");
  assert.match(script, /GET \/health /);
  assert.match(script, /GET \/openapi\.json /);
  assert.match(script, /GET \/mcp\/server-card /);
  assert.match(script, /GET \/conventions /);
  assert.match(script, /GET \/flavors /);
  assert.match(script, /POST \/label /);
  assert.match(script, /POST \/lint-document /);
  assert.match(script, /POST \/label-report /);
  assert.match(script, /POST \/mcp /);
  assert.match(script, /server\/discover/);
  assert.match(script, /2026-07-28/);
  assert.match(script, /label_document/);
  assert.ok((fs.statSync(VERIFY_LIVE).mode & 0o111) !== 0, "is executable");
  if (process.platform !== "win32") {
    execFileSync("sh", ["-n", VERIFY_LIVE], { stdio: "pipe" });
  }
});

/** A local stand-in for the deployed API: the live contract's responses,
 * answering 400 when a request is not the shape verify-live.sh sends. */
async function startStubApi(options: { healthVersion?: string } = {}) {
  const pkg = readJson(PACKAGE_JSON);
  const healthVersion = options.healthVersion ?? pkg.version;
  const clauseLabels = {
    scope: { assignment: "1", reference: "Clause 1" },
    requirements: { assignment: "2", reference: "Clause 2" },
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf-8");
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers, connection: "close" });
      res.end(JSON.stringify(body));
    };
    const badRequest = (message: string) =>
      send(400, { error: { code: "KALEIDL_INVALID_REQUEST", message } });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    let body: any;
    try {
      body = raw === "" ? undefined : JSON.parse(raw);
    } catch {
      return badRequest("body is not JSON");
    }
    switch (`${req.method} ${url.pathname}`) {
      case "GET /health":
        return send(200, { status: "ok", version: healthVersion });
      case "GET /openapi.json":
        return send(200, { openapi: "3.2.1", paths: { "/label": {}, "/mcp": {}, "/mcp/server-card": {} } });
      case "GET /mcp/server-card":
        return send(
          200,
          {
            $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
            name: "io.github.kaleidl/kaleidl",
            version: healthVersion,
            title: "Kaleidl",
            description: "Validate, lint, label and explain MN 112 (LADL) profiles and document trees.",
            websiteUrl: "https://www.kaleidl.org",
            repository: { url: "https://github.com/kaleidl/kaleidl-ts", source: "github", id: "1474170620" },
            remotes: [
              {
                type: "streamable-http",
                url: "https://api.kaleidl.org/mcp",
                supportedProtocolVersions: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"],
              },
            ],
          },
          {
            "content-type": "application/mcp-server-card+json",
            "cache-control": "public, max-age=3600",
            etag: '"stub-server-card-etag"',
            "access-control-allow-origin": "*",
            "access-control-expose-headers": "ETag",
          },
        );
      case "GET /conventions":
        return send(200, {
          conventions: Array.from({ length: 7 }, (_, i) => ({ id: `convention-${i}`, title: "t", description: "d" })),
        });
      case "GET /flavors":
        return send(200, {
          flavors: Array.from({ length: 36 }, (_, i) => ({ id: `flavor-${i}`, title: "t", description: "d" })),
        });
      case "POST /label":
        if (typeof body?.profile !== "string" || !body.profile.includes('LabelStyle "ISOClauseStyle"')) {
          return badRequest("expected the ISO clause profile");
        }
        if (body.document?.root?.id !== "doc") {
          return badRequest("expected the document tree");
        }
        return send(200, {
          labels: clauseLabels,
          manifest: { scope: { assignment: "1" }, requirements: { assignment: "2" } },
        });
      case "POST /lint-document":
        if (body?.document?.root?.children?.[0]?.target !== "ghost") {
          return badRequest("expected the dangling-target document");
        }
        return send(200, {
          findings: [
            { code: "dangling_target", severity: "error", element: "c1", message: "Element 'c1' targets unknown element id 'ghost'." },
          ],
        });
      case "POST /label-report":
        if (typeof body?.profile !== "string" || body.document?.root?.id !== "doc") {
          return badRequest("expected the profile and document");
        }
        return send(200, { labels: clauseLabels, anchors: {}, errors: [] });
      case "POST /mcp": {
        if (req.headers["mcp-protocol-version"] !== "2026-07-28" || req.headers["mcp-method"] !== body?.method) {
          return send(400, {
            jsonrpc: "2.0",
            id: body?.id ?? null,
            error: { code: -32020, message: "Header mismatch" },
          });
        }
        const meta = {
          "io.modelcontextprotocol/serverInfo": { name: "kaleidl", version: pkg.version },
        };
        if (body.method === "server/discover") {
          return send(200, {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              resultType: "complete",
              supportedVersions: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"],
              capabilities: {
                tools: { listChanged: false },
                resources: { listChanged: false },
                prompts: { listChanged: false },
              },
              _meta: meta,
            },
          });
        }
        if (body.method === "tools/call" && body.params?.name === "label_document") {
          if (req.headers["mcp-name"] !== "label_document") {
            return badRequest("Mcp-Name must be label_document");
          }
          return send(200, {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              resultType: "complete",
              content: [{ type: "text", text: JSON.stringify(clauseLabels) }],
              structuredContent: clauseLabels,
              _meta: meta,
            },
          });
        }
        return badRequest("unexpected MCP method");
      }
      default:
        return send(404, { error: { code: "KALEIDL_NOT_FOUND", message: "no route" } });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object", "the stub server bound a port");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

/** Runs verify-live.sh asynchronously — the stub API lives in this
 * process, so the event loop must stay free while the script runs. */
function runVerifyLive(base: string): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) => {
    execFile("sh", [VERIFY_LIVE, "--base", base], { cwd: ROOT, encoding: "utf-8" }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      resolve({ status: code, output: `${stdout}${stderr}` });
    });
  });
}

test("worker/verify-live.sh passes against a healthy API and reports failures", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX shell script");
    return;
  }
  const { server, base } = await startStubApi();
  try {
    const ok = await runVerifyLive(base);
    assert.equal(ok.status, 0, ok.output);
    assert.match(ok.output, /verify-live: all 10 checks passed/);
    for (const name of [
      "GET /health",
      "GET /openapi.json",
      "GET /mcp/server-card",
      "GET /conventions",
      "GET /flavors",
      "POST /label",
      "POST /lint-document",
      "POST /label-report",
      "POST /mcp server/discover",
      "POST /mcp tools/call label_document",
    ]) {
      assert.ok(ok.output.includes(`ok   ${name}`), `reports ok for ${name}\n${ok.output}`);
    }
  } finally {
    await closeServer(server);
  }

  // A wrong /health version fails with a readable report and a non-zero exit.
  const wrong = await startStubApi({ healthVersion: "0.0.0" });
  try {
    const bad = await runVerifyLive(wrong.base);
    assert.notEqual(bad.status, 0);
    assert.match(bad.output, /FAIL GET \/health/);
    assert.match(bad.output, /expected status ok and version \d+\.\d+\.\d+/);
    assert.match(bad.output, /verify-live: FAILED — \d+ of 10 checks failed/);
  } finally {
    await closeServer(wrong.server);
  }

  // An unreachable base aborts after /health with a readable report.
  const closed = await startStubApi();
  const closedBase = closed.base;
  await closeServer(closed.server);
  const unreachable = await runVerifyLive(closedBase);
  assert.notEqual(unreachable.status, 0);
  assert.match(unreachable.output, /FAIL GET \/health/);
  assert.match(unreachable.output, /is not reachable; aborting/);
});
