# ADR: Effect v4 on strict TypeScript 7, checked by tsc and effect-tsgo

Status: accepted · Since: 0.1.0

## Context

The standard's projects are written in Effect v4 (decision 9) on TypeScript 7. Effect's own diagnostics catch mistakes
the compiler can't see: an Effect that is created and never run, missing services, untyped failures. On TypeScript 7
those diagnostics come only from `@effect/tsgo`; `@effect/language-service` refuses TypeScript 7.

## Decision

- Every project extends `@standard/rules/tsconfig/base.json`: strict, `exactOptionalPropertyTypes`,
  `noUncheckedIndexedAccess`, Node ESM module resolution, and the `@effect/language-service` plugin entry with
  @effect/tsgo's default severities. `standard:tsconfig-drift` fails a project whose config doesn't extend it, turns
  one of its strict flags off, changes its Effect plugin entry, or sets `generateTrace`.
- A project has one `tsconfig.json` that includes its sources. Solution-style configs (`references` and no files of
  their own) aren't supported yet: `check` stops on one, since it would type-check nothing.
- `check` runs `tsc` with `--generateTrace null` and its build info in a temporary folder of its own, so a project's
  config can't make it write files elsewhere.
- `check` runs `tsc --noEmit` and `effect-tsgo diagnostics` on the whole project, also under `--affected`.
- Every compiler error is one rule, `ts:type-error`. Every Effect diagnostic reported at error or warning severity is
  `effect:<name>`; suggestions are editor hints and are not reported.
- TypeScript errors and Effect errors can't be baselined; Effect warnings can.
- `effect` is an exact 4.x pin in each project, and `typescript` is declared at exactly the version the standard pins,
  because effect-tsgo finds TypeScript in the project's own `node_modules`.

## Consequences

- A type error or an Effect error always fails `check`; the only way past it is to fix the code.
- Upgrading `@effect/tsgo` can change which diagnostics are on by default. Each such rule needs a catalog entry before
  the upgrade ships, or `check` stops with a missing-entry error.
