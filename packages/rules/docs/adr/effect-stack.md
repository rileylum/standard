# ADR: Effect v4 on strict TypeScript 7, checked by tsc and effect-tsgo

Status: accepted · Since: 0.1.0

## Context

The standard's projects are written in Effect v4 (decision 9) on TypeScript 7. Effect's own diagnostics catch mistakes
the compiler can't see: an Effect that is created and never run, missing services, untyped failures. On TypeScript 7
those diagnostics come only from `@effect/tsgo`; `@effect/language-service` refuses TypeScript 7.

## Decision

- Every project extends `@standard/rules/tsconfig/base.json`: strict, `exactOptionalPropertyTypes`,
  `noUncheckedIndexedAccess`, Node ESM module resolution, and the `@effect/language-service` plugin entry with
  @effect/tsgo's default severities.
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
