# ADR: One context map, enforced by fallow

Status: accepted · Since: 0.1.0

## Context

The standard asks for one place that declares the module graph, and uses fallow to enforce boundaries, unused
code, duplication and complexity, with per-module test zones generated rather than hand-written, and keeps
dependency-cruiser as the swap-back. fallow's boundary rules can't carry custom messages, files outside every zone are
unrestricted unless `requireAllFiles` is on, and a zone with no rule is allow-all.

## Decision

- Each project declares its modules in `standard.json`: each module's `path` (a folder, or one entry file such as
  `src/main.ts`) and the modules it `mayUse`. It is JSON so a hook can tell a narrowing edit from a widening one.
- `check` generates `.standard/fallow.json` from it on every run; nobody edits that file. It extends
  `@standard/rules/fallow/base.json` and holds, per folder module: a zone whose only public file is `index.ts`, a test
  zone (its tests may use only the module's own `index.ts` and `testing/`, and the `testing/` test layers of the
  modules it may use) and a `testing/` zone, both listed before the module's own zone; a rule for every zone; and
  `requireAllFiles`, which exempts only tool configs at the project root (`*.config.{ts,mts,cts,js,mjs,cjs}`). A
  module's test files are the ones Vitest finds by default, `*.test.*` and `*.spec.*` (in every
  extension `check` type-checks), so neither name lets a test past the module's `index.ts`. Test files and
  entry-file modules are fallow entry points.
- A module's optional `entries` are the files a tool loads by path (plugins, scripts), each named on its own: an
  entry is a file that exists inside the module, with no glob characters, or `standard.json` is invalid (exit 2).
  They are fallow entry points and never public files: other modules reach the module only through its `index.ts`
  (or `index.js`, for a JavaScript module such as the package's `oxlint/`). Adding an entry widens the map, so it is
  reviewed like a new edge; a glob could otherwise keep files alive that nobody listed, and an entry that matches
  nothing would quietly keep nothing alive.
- A module's optional `vendored` lists folders inside it that hold upstream code kept as it is. Only
  `standard:untyped-file` skips them, so the project's tsconfig may leave them out; every other rule still runs.
  Each folder must lie inside the module and hold files, or `standard.json` is invalid (exit 2). See
  [vendored-code](vendored-code.md).
- The `mayUse` graph has no cycles: a cycle, direct or through other modules, is
  `standard:module-cycle`, whatever the files import.
- Map drift is a failing finding: `standard:missing-module`, `standard:unmapped-file`,
  `standard:forbidden-dependency`, and (from the edges pass) `standard:unused-dependency`. None can be baselined.
- Widening the map (a new module, edge or entry) is a change to `standard.json` of its own, reviewed as such. Narrowing
  is allowed in any change.
- `fallow/base.json` keeps unused code and duplication on, cognitive complexity at 15, and turns off the CRAP score
  (no coverage data in a static check) and the policy detector (no rule packs). Every other fallow finding is
  `fallow:<issue>`.
- `fallow/base.json` also turns off `duplicate-exports` (fallow:duplicate-export). Every module is reached only
  through its own `index.ts`, so modules are namespaces: the same name in two entries (each acl adapter's `make`
  and `decode`, `baseline.read` and `pins.read`) is the shared shape the standard asks for, and importers alias it. The ambiguity the rule guards
  against comes from `export *` and root barrels, which the standard already bans (`standard/no-export-all`,
  `standard/no-root-reexport`).
- Inline suppressions are not allowed; `standard:inline-suppression` reports them. `fallow/base.json` sets
  `keepExportTags` to `[]`, so a JSDoc visibility tag (`@internal`, `@public`, `@alpha`, `@beta`) can't keep an
  unused export out of `fallow:unused-export` either.
- Ignore files can't hide committed code either: fallow skips what `.gitignore` and `.ignore` files match, and has no
  flag to stop it, so every tracked file that an ignore rule matches is `standard:ignored-file`.
- TSX and JSX are out of scope for this version: every `.tsx` or `.jsx` file is `standard:unsupported-file`, so UI
  code fails loudly instead of passing half-checked (the suppression scanner reads only TS/JS syntax).

## Consequences

- Whoever meets a forbidden import can't quietly widen the map to get past it: the edge is a reviewed change to
  `standard.json`, or the code changes.
- `check` runs fallow twice: once with the real allow lists, and once, unscoped, with every allow list empty, which
  reports each real import edge for `standard:unused-dependency`.
- Upgrading fallow can add issue kinds. Each needs a catalog entry (`fallow/gen-docs.ts` writes them) before the
  upgrade ships, or `check` stops with a missing-entry error.
