# ADR: Cloudflare's oxlint config as the lint base, plus the standard's own rules

Status: accepted · Since: 0.1.0

## Context

Decision 17 names `@cloudflare/oxlint-config` as the lint base. It extends the nkzw base, which brings type-aware
rules (`no-floating-promises`, `switch-exhaustiveness-check`, `no-unsafe-*`), most of anti-slop's generic rules (as
`quality/*`), and react, jsx-a11y and vitest rules that stay inert without JSX or tests.

## Decision

- The preset (`oxlint/preset.js`) extends Cloudflare's config as it is, with `env` and `ignorePatterns` set explicitly
  as its README asks. `check` runs oxlint with `--ignore-path` set to the package's empty `oxlint/ignore`, so a
  project's `.eslintignore` can't take files out of the lint; only the preset's `ignorePatterns` (`node_modules`) do. Rules it enables and the standard doesn't change are *inherited*: their catalog entries are
  generated (`docs/rules/oxlint/inherited/`), their message is oxlint's own, and their doc links the rule's upstream page.
- On top, the standard adds rules oxlint or Cloudflare don't have: the anti-slop rules Cloudflare lacks
  (`anti-slop/*`, vendored), and its own plugin, `oxlint/plugins/standard/`, for decision 2's bans on `export *` and
  root barrels (`standard/no-export-all`, `standard/no-root-reexport`).
- `quality/no-object-parameters` is off until it has been judged on Effect code (`plugins/anti-slop/UPSTREAM.md`).
- Each rule the standard adds or configures has a hand-written doc and a violation fixture.

## Consequences

- An upgrade of Cloudflare's config can turn on new rules. Their entries are regenerated
  (`node oxlint/gen-inherited.ts` after `RECORD=1 pnpm test:real`), and the release is a minor one: existing
  violations go into each consumer's baseline.
- oxlint's JS plugins are alpha and not covered by semver, so oxlint and `@oxlint/plugins` are pinned together.
