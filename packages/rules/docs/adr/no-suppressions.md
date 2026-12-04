# ADR: no inline suppressions; a known violation goes in the baseline, with an ADR

Status: accepted · Since: 0.1.0

## Context

The standard allows no inline suppressions. Each engine `check` runs has its own comment that switches a rule off for
a line or a file, so the standard's rules can be weakened one comment at a time, out of sight of review. fallow's own
`added-suppression` check only runs in `fallow audit` on a diff and defaults to a warning, and edit hooks only see an
agent's edits in a session: a suppression from a human, a merge or a script would still pass CI.

## Decision

- `check` scans every JS/TS file git sees under the root for suppression comments of all four engines (oxlint and
  eslint disables, fallow ignores and `@expected-unused`, TypeScript's ignore, expect-error and nocheck, and Effect's
  `@effect-diagnostics`), and reports each as `standard:inline-suppression`.
- It runs on the whole tree in full and `--affected` runs alike, and it can't be baselined.
- A known violation that can't be fixed now goes in the baseline
  (`check --save-baseline --rule <id> --adr docs/adr/<name>.md`), where it is counted, visible, and not allowed to
  grow; the ADR it names records the reason, and a baselined rule with no ADR gets a
  `standard:baseline-unexplained` warning. Type errors, Effect errors and
  `standard:*` findings can't be baselined, so they must be fixed.
- fallow's `require-suppression-reason` and `added-suppression` are not used: this scan covers them.

## Consequences

- A test that needs to exercise a type error can't use `@ts-expect-error`; it has to be written another way (a
  fixture compiled by the test, or a type-level assertion).
- The scan is textual: a marker word inside any comment counts, even in prose. Write about markers in docs, not in
  source comments.
- The standard's own source can't hold a marker in a comment either, so its tests build marker text by concatenation.
