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

### Exception: vendored JavaScript isn't type-checked

TypeScript errors can't be baselined, and with `checkJs` tsc reports 47 type errors in the vendored anti-slop
plugins: upstream writes plain JavaScript with no types for ESLint's and oxlint's AST. They are upstream's, not
ours, and fixing them would break the byte-close copy this ADR keeps. So, as the one sanctioned narrowing of what
`check` checks:

- The package's `tsconfig.json` excludes `oxlint/plugins/anti-slop`, and its `standard.json` lists that folder
  under the `oxlint` module's `vendored`, so `standard:untyped-file` doesn't report it.
- Nothing else is exempt: oxlint, fallow, the suppression scan and every `standard:*` rule still run on the folder,
  and its lint findings stay in the baseline.
- The package's own JavaScript (`oxlint/preset.js`, `oxlint/index.js`, `oxlint/plugins/standard/`) is type-checked:
  the tsconfig sets `checkJs`, and each file starts with `// @ts-check` as well.
- A project that vendors code may do the same: list the folder under its module's `vendored` and exclude it from
  its tsconfig, with an ADR saying why. A `vendored` folder must lie inside its module and hold files.

## Consequences

- A re-sync from upstream starts from a byte-close copy. After it, `check --save-baseline` records the new counts in
  the same change, and review sees the baseline's diff.
- A finding that a re-sync adds in vendored code shows as baseline growth in CI, like any other.
- The same rule applies to any later vendored code: copy it as it is, map it, and baseline it with a link to this
  ADR: `check --save-baseline --rule <id> --adr docs/adr/vendored-code.md`.
