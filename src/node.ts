/**
 * kaleidl node entry: file-system loaders over the pure core. The
 * browser-facing entry is src/index.ts — it must stay platform-free,
 * the same split rhoella-ts uses.
 */
import { createRequire } from "node:module";
import * as fs from "node:fs";
import { loadProfile, type Profile } from "./index.js";
import { LML_ARTIFACT, profileFromLmlTree } from "./lml.js";

export function loadProfileFile(path: string): Profile {
  return loadProfile(fs.readFileSync(path, "utf-8"));
}

let lmlRuntime: Promise<any> | null = null;

async function lmlParse(source: string): Promise<any> {
  if (!lmlRuntime) {
    lmlRuntime = (async () => {
      const require = createRequire(import.meta.url);
      const { initialize, PargRuntime } = await import("parsanol/browser");
      await initialize(fs.readFileSync(require.resolve("parsanol/wasm")));
      return new PargRuntime(LML_ARTIFACT);
    })();
  }
  const runtime = await lmlRuntime;
  return runtime.parseShape(source, "main");
}

export async function loadLml(source: string): Promise<Profile> {
  return profileFromLmlTree(await lmlParse(source));
}

export async function loadLmlFile(path: string): Promise<Profile> {
  return loadLml(fs.readFileSync(path, "utf-8"));
}
