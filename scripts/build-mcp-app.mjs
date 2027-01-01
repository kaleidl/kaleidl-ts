// Bundles the MCP App view (ui/label-app.ts) with esbuild into the
// single self-contained HTML page ui/label-app.html and writes the
// committed TypeScript string module src/mcp-app-html.ts that the MCP
// server serves at ui://kaleidl/label-manifest.html
// (kaleidl/kaleidl-ts#170).
//
// The page inlines everything — the bundled script, the styles, no
// external origins — so the server module stays a plain string import
// (CJS- and edge-safe) and the resource's default-deny CSP holds.
//
//   node scripts/build-mcp-app.mjs           # regenerate
//   node scripts/build-mcp-app.mjs --check   # fail if out of sync
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = new URL("../", import.meta.url);
const entry = fileURLToPath(new URL("ui/label-app.ts", root));
const templatePath = fileURLToPath(new URL("ui/label-app.html", root));
const outPath = fileURLToPath(new URL("src/mcp-app-html.ts", root));
const PLACEHOLDER = "/*__KALEIDL_MCP_APP_BUNDLE__*/";

const template = readFileSync(templatePath, "utf8");
if (!template.includes(PLACEHOLDER)) {
  console.error(`ui/label-app.html is missing the ${PLACEHOLDER} script placeholder`);
  process.exit(1);
}

const result = await build({
  entryPoints: [entry],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  charset: "utf8",
  legalComments: "none",
  write: false,
  logLevel: "silent",
});

let bundle = result.outputFiles[0].text;
// An inline <script> ends at the first `</script`; escape the slash so no
// string or regex literal in the bundle can close the element early.
bundle = bundle.replace(/<\/script/gi, "<\\/script");
if (/<!--/.test(bundle)) {
  console.error("the bundled MCP App script contains `<!--`, which is unsafe inside an inline <script>");
  process.exit(1);
}

const html = template.replace(PLACEHOLDER, () => bundle);
const out = `// Generated from ui/label-app.html and ui/label-app.ts by
// scripts/build-mcp-app.mjs — do not edit by hand.
//
// The bundled MCP App view served at ui://kaleidl/label-manifest.html
// (kaleidl/kaleidl-ts#170): one self-contained HTML document with the
// view script inlined. It is a plain string constant so the MCP server
// modules stay CJS- and edge-safe.
export const MCP_APP_HTML = ${JSON.stringify(html)};
`;

if (process.argv.includes("--check")) {
  let existing = "";
  try {
    existing = readFileSync(outPath, "utf8");
  } catch {
    // treated as missing below
  }
  if (existing !== out) {
    console.error(
      "src/mcp-app-html.ts is out of sync with ui/label-app.ts / ui/label-app.html — run node scripts/build-mcp-app.mjs",
    );
    process.exit(1);
  }
  console.log("mcp-app-html.ts matches the bundled ui/label-app view");
} else {
  writeFileSync(outPath, out);
  console.log(`mcp-app-html.ts regenerated from ui/label-app (${html.length} bytes of HTML)`);
}
