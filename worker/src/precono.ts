/**
 * The Worker's edge entry for the Precono diagnostics SDK
 * (`worker/wrangler.toml` aliases `precono` here).
 *
 * `precono/browser` (0.1.2) installs its embedded schema with a bare
 * side-effect import (`import "./schema-embedded.js"`), which a bundler
 * honoring the package's `"sideEffects": false` drops — esbuild, and so
 * Wrangler — leaving `toSarif` without a schema source ("Precono schema
 * source is not configured; import the package entry point"). Importing
 * the embedded module for a used export keeps it, and its top-level
 * `setSchemaSource` call, in the bundle. Everything else is the public
 * browser/edge API.
 */
export * from "../../node_modules/precono/dist/browser.js";
import { embeddedSchemas } from "../../node_modules/precono/dist/schema-embedded.js";

// A top-level call referencing the import, so tree shaking keeps the
// embedded-schema module (and the setSchemaSource side effect).
embeddedSchemas();
