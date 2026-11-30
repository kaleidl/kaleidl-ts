# kaleidl-ts

MN 112 labeling engine — TypeScript port of the Ruby
[kaleidl](https://github.com/kaleidl/kaleidl) reference.

Conformance contract: [kaleidl/kaleidl-testsuite](https://github.com/kaleidl/kaleidl-testsuite)
(vendored under `vectors/`). The golden-tree parity test
(`test/golden.test.ts`) is the acceptance target: the engine must
reproduce the reference label map exactly.

## Status

Initial port. Profile loading, context chains, per-context counters,
conditional templates, and assignment/reference label forms are
implemented; the golden-parity test currently fails on the annex-scoped
members (counter anchoring does not restart per annex and `%parent`
binds empty for notes/examples) — the resolution ranking and anchoring
need one more pass mirroring the Ruby association-chain model
(`kaleidl` `Runtime::Engine#resolve_own_label`).
