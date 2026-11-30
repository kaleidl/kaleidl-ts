/**
 * Shared node loaders over the pure core, parameterized by the host
 * module system's bare-specifier resolver. The ESM entry (node.ts)
 * injects createRequire(import.meta.url) and the CJS entry (node-cjs.ts)
 * injects the real CommonJS require: import.meta cannot appear in the
 * CJS build, so the resolver cannot live in this shared file.
 *
 * The browser-facing entry is src/index.ts — it must stay platform-free,
 * the same split rhoella-ts uses.
 */
import * as fs from "node:fs";
import { loadProfile, type Profile } from "./index.js";
import { LML_ARTIFACT, profileFromLmlTree } from "./lml.js";

export interface NodeLoaders {
  loadProfileFile(path: string): Profile;
  loadLml(source: string): Promise<Profile>;
  loadLmlFile(path: string): Promise<Profile>;
}

export function nodeLoaders(resolve: (spec: string) => string): NodeLoaders {
  let lmlRuntime: Promise<any> | null = null;

  async function lmlParse(source: string): Promise<any> {
    if (!lmlRuntime) {
      lmlRuntime = (async () => {
        const { initialize, PargRuntime } = await import("parsanol/browser");
        await initialize(fs.readFileSync(resolve("parsanol/wasm")));
        return new PargRuntime(LML_ARTIFACT);
      })();
    }
    const runtime = await lmlRuntime;
    return runtime.parseShape(source, "main");
  }

  async function loadLml(source: string): Promise<Profile> {
    return profileFromLmlTree(await lmlParse(source));
  }

  return {
    loadProfileFile(path: string): Profile {
      return loadProfile(fs.readFileSync(path, "utf-8"));
    },
    loadLml,
    loadLmlFile(path: string): Promise<Profile> {
      return loadLml(fs.readFileSync(path, "utf-8"));
    },
  };
}
