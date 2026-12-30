#!/usr/bin/env node
/**
 * The `kaleidl` bin (kaleidl/kaleidl-ts#109): runs the CLI in cli-core.ts.
 * No top-level await and no import.meta, so the dual build emits the entry
 * in both module systems (the package `bin` is dist/cli.js).
 */
import { runCli } from "./cli-core.js";

runCli(process.argv.slice(2)).then(
  (status) => {
    process.exitCode = status;
  },
  (error) => {
    process.stderr.write(`kaleidl: ${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  },
);
