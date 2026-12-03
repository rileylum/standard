---
id: standard:tsconfig-drift
fix: Extend @standard/rules/tsconfig/base.json and don't override its strict flags or the Effect plugin; record a real exception in an ADR and the standard.
adr: effect-stack
since: 0.1.0
---

# standard:tsconfig-drift

Reported on `tsconfig.json`, once per way the project's TypeScript config has drifted from the standard's.

**What it catches:** `check` type-checks the project with its own `tsconfig.json`, so a config that leaves the
standard's settings behind would quietly switch the type and Effect gates off. The rule reads the config as `tsc`
resolves it (`tsc --showConfig`) and the chain of files it extends, and reports when:

- the chain doesn't extend `@standard/rules/tsconfig/base.json`, directly or through another config;
- a strict flag the base turns on is turned off: `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`,
  `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, or any flag `strict` implies, such as
  `strictNullChecks` or `noImplicitAny`;
- the `@effect/language-service` plugin entry differs from the base's, for example a `diagnosticSeverity` that turns
  an Effect diagnostic off, or a `plugins` list that leaves the entry out;
- `noCheck` is set. It turns off type checking and the Effect diagnostics; `check` runs `tsc` with `--noCheck false`.
- `generateTrace` is set. `tsc` would write trace files wherever it points; `check` runs `tsc` without it.

**Example:** `tsconfig.json's @effect/language-service plugin entry is [{"diagnosticSeverity":{"floatingEffect":"off"},"name":"@effect/language-service"}], not [{"diagnosticSeverity":{},"name":"@effect/language-service"}] as in @standard/rules/tsconfig/base.json, so the Effect diagnostics don't run as the standard sets them.`

**Fix:** extend `@standard/rules/tsconfig/base.json` and remove the override. Other compiler options (`types`,
`paths`, a stricter flag the base leaves off) are yours to set. `include`, `exclude` and `files` are too, as long as
they take every file in a module: one they leave out is `standard:untyped-file`. If the project really needs an
exception, record it in an ADR and change the standard, so every project gets the same rule.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
