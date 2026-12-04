# ADR: Effect v4 only, written the Effect way

Status: accepted · Since: 0.1.0

## Context

Effect 4 folded the v3 satellite packages into `effect` itself, as subpaths (`effect/http`, `effect/http-api`,
`effect/rpc`, `effect/sql`, `effect/cluster`, `effect/ui`, …), and renamed much of the v3 API.
An agent trained on v3 code reaches for the old packages and for hand-rolled versions of what Effect
provides: `_tag` comparisons instead of `Match` or `catchTag`, literal `_tag` objects instead of constructors, service
constructors imported instead of layers provided.

## Decision

- The oxlint preset bans `@effect/platform`, `@effect/rpc`, `@effect/cluster`, `@effect/sql` and their subpaths with
  `no-restricted-imports`, everywhere. v3 API names need no rule: v4 doesn't export them, so tsc fails on them.
- The preset enables anti-slop's five Effect rules (`anti-slop-effect/*`), vendored in
  `oxlint/plugins/anti-slop/effect/`.

## Consequences

- Upgrading to a new Effect release is an exact-pin bump in each project; the ban list grows only when Effect moves
  another package.
- The anti-slop Effect rules are syntactic: they can't see types, so a `_tag` on a non-Effect value is flagged too.
  That code is changed or baselined with an ADR.
