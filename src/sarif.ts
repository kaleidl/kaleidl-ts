/**
 * Precono SARIF projection (kaleidl/kaleidl-ts#107): the SDK's `toSarif`
 * over the diagnostics the core produces.
 *
 * Kept out of the pure entry (`src/index.ts`) because `precono` is an
 * ESM-only package: the pure entry imports it for types only, so the
 * browser bundle and the CJS build do not load it. This module is the
 * `kaleidl/sarif` export (ESM, like `kaleidl/wasm`).
 */
import { toSarif, type Diagnostic, type Diagnostics } from "precono";
import {
  lint,
  lintDiagnostics,
  PRECONO_SCHEMA_VERSION,
  type Finding,
  type Profile,
} from "./index.js";

/** A Precono `Diagnostics` payload: the diagnostics in a payload the SDK
 * validates (including each diagnostic's `fix`), or a bare list. */
function payload(
  diagnostics: readonly Diagnostic[] | Diagnostics,
): Record<string, unknown> {
  if (Array.isArray(diagnostics)) {
    return {
      schema_version: PRECONO_SCHEMA_VERSION,
      diagnostics: [...diagnostics],
    };
  }
  return diagnostics as unknown as Record<string, unknown>;
}

/**
 * The SARIF 2.1.0 log for `diagnostics`, projected through the SDK's
 * `toSarif` — the payload is parsed and validated by the SDK first (a
 * fix that does not satisfy the Precono schema is rejected there).
 */
export function diagnosticsSarif(
  diagnostics: readonly Diagnostic[] | Diagnostics,
): Record<string, unknown> {
  return toSarif(payload(diagnostics));
}

/**
 * The SARIF 2.1.0 log for a lint run: the findings of `lint(profile)`,
 * or findings passed directly — each mapped to its Precono diagnostic
 * and projected through the SDK's `toSarif`.
 */
export function lintSarif(
  profileOrFindings: Profile | readonly Finding[],
): Record<string, unknown> {
  const findings: readonly Finding[] = Array.isArray(profileOrFindings)
    ? profileOrFindings
    : lint(profileOrFindings as Profile);
  return diagnosticsSarif(lintDiagnostics([...findings]));
}
