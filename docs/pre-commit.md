# Pre-commit hook

The repository publishes a [pre-commit](https://pre-commit.com) hook,
`kaleidl-verify`, in `.pre-commit-hooks.yaml`. It runs the `kaleidl`
CLI's `verify` subcommand over a profile and a document and fails the
commit on any label drift.

The hook entry is `npx --yes kaleidl verify` with `language: system`,
`pass_filenames: false` and `require_serial: true`: you pass the profile
and document paths (and any `verify` options) as `args` in your
`.pre-commit-config.yaml`.

## Configuration

```yaml
repos:
  - repo: https://github.com/kaleidl/kaleidl-ts
    rev: v0.1.32  # pin a released tag or a commit SHA
    hooks:
      - id: kaleidl-verify
        args: ["iso_iec_label_style.lml", "document.json"]
```

With a labels map and options:

```yaml
repos:
  - repo: https://github.com/kaleidl/kaleidl-ts
    rev: v0.1.32
    hooks:
      - id: kaleidl-verify
        args: ["--labels", "labels.json", "--format", "json", "iso_iec_label_style.lml", "document.json"]
```

The document JSON carries its labels inline (`label` or
`kaleidl-assignment` / `kaleidl-reference` fields) or is checked
against a `--labels FILE` map. The hook exits non-zero on any drift
(`changed`, `missing` or `unexpected` labels) or when the profile does
not load.

## Running

```sh
pre-commit install
pre-commit run kaleidl-verify --all-files
```

## Notes

- `language: system` requires Node.js ≥ 22 on the machine and network
  access to fetch `kaleidl` through `npx` (unless it is already in the
  npx cache).
- To pin the package version the hook executes, override `entry`:

  ```yaml
  - id: kaleidl-verify
    entry: npx --yes kaleidl@0.1.32 verify
    args: ["iso_iec_label_style.lml", "document.json"]
  ```

- `pass_filenames: false` means pre-commit does not append the staged
  files; name the profile and document in `args` explicitly.
- `require_serial: true` runs the hook one file/config at a time (the
  first `npx` call resolves the package; serial runs avoid races).
