# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.11 (latest release) | yes |
| anything older | no |

## Reporting a vulnerability

Report it privately through GitHub private vulnerability reporting: open a
security advisory at
https://github.com/kaleidl/kaleidl-ts/security/advisories/new — not a
public issue. An advisory stays private while it is drafted and discussed.
An engine-level report travels to the core repository,
[kaleidl-rs](https://github.com/kaleidl/kaleidl-rs).

## Scope

Kaleidl is a labeling engine: it reads a profile (LML or YAML) and a
document tree and computes label strings. It opens no ports and makes no
outbound requests, so there is no network surface; the surface is the code
that parses profile and document files.

In scope: a crafted profile or document that crashes, hangs or exhausts
memory in the browser-pure core or in the Node loaders, which resolve
whatever path the host hands them. Out of scope: a host that passes
untrusted input somewhere else, or anything needing access to the machine.
