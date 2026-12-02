# ADR: vendored code stays as upstream wrote it, and its findings are baselined

Status: accepted · Since: 0.1.0

## Context

The package vendors part of anti-slop's oxlint plugins (`oxlint/plugins/anti-slop/`, with `UPSTREAM.md`), because
anti-slop is not on npm and is meant to be copied. Upstream's style isn't the standard's: run on itself, the
package's check reports 40 findings in that folder, mostly `eslint/curly` and `anti-slop/no-runtime-typeof` in the
rules' own AST checks.

Fixing them would make the copy drift from upstream, so every re-sync would turn into a merge. Excluding the folder
from check (an ignore pattern) would hide it from every rule, including new ones, which the no-suppressions ADR treats as
weakening.

## Decision

- Vendored code is copied as upstream wrote it (after type stripping, as `UPSTREAM.md` records) and is not
  restyled.
- Its findings go into the package's own baseline, `.standard/baseline.json`, like any known debt: they are listed
  per rule and file, and they can only shrink. Only vendored code is baselined. Findings anywhere else in the
  package are fixed.
- The baseline holds no `standard:*` finding for vendored code. The context map places the vendored folder in the
  `oxlint` module, and the plugins are listed under that module's `entries`, because oxlint loads them by path and
  nothing imports them.

## Consequences

- A re-sync from upstream starts from a byte-close copy. After it, `check --save-baseline` records the new counts in
  the same change, and review sees the baseline's diff.
- A finding that a re-sync adds in vendored code shows as baseline growth in CI, like any other.
- The same rule applies to any later vendored code: copy it as it is, map it, and baseline it with a link to this
  ADR.
