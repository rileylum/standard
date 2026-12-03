# anti-slop (vendored, subset)

- Source: https://github.com/dmmulroy/anti-slop
- Commit: 13909c9e07590f5a85d93c62712259fe14a883f7 (2026-10-13), taken from medrengard-web's vendored copy
  (`~/dev/factory-archive/medrengard-web/tools/oxlint/anti-slop/`, which records no deviations from upstream's
  `skills/install-anti-slop/assets/anti-slop/`).
- Installed at: `oxlint/plugins/anti-slop/` (plugin `anti-slop`) and `oxlint/plugins/anti-slop/effect/` (plugin
  `anti-slop-effect`), registered in `oxlint/preset.js`.
- Dependencies: `oxlint` and `@oxlint/plugins` pinned together at 1.95.0 in `package.json`.
- Licence: MIT, upstream's `LICENSE` beside this file.

## What is vendored

Only the rules `@cloudflare/oxlint-config` 0.2.0 doesn't already carry (design P6). Its nkzw base ships twelve of
anti-slop's eighteen generic rules as `quality/*`, under the same names: no-array-filter-map,
no-chained-type-assertions, no-conditional-empty-object-spread, no-known-value-widening, no-object-parameters,
no-reduce-accumulator-copy, no-reflect-apply, no-reflect-get, no-unknown-returns, no-unknown-type-aliases,
no-unsafe-dictionary-type, no-widen-then-assert. Those stay Cloudflare's. The match is by rule name; the two copies'
code was not compared.

Vendored here:

| Plugin | Rule |
| --- | --- |
| anti-slop | no-module-mocking, no-runtime-typeof, no-shape-in-symbol-names, no-unknown-parameters, require-safety-comment-for-type-assertion |
| anti-slop-effect | no-manual-effect-error-tag, no-manual-tag-comparison, no-manual-tagged-construction, no-service-constructor-imports, prefer-effect-match |

The Effect plugin is registered for the first time here; medrengard-web copied it but never registered it.

Left out:

- `require-readable-spacing`: a blank-line layout rule built on ~1,000 lines of vendored eslint-stylistic. Layout is a
  formatter's job, and the standard has no formatter (design §4).
- Upstream's tests, as in medrengard-web.

## Deviations

- **JavaScript, not TypeScript.** Each file was type-stripped with Node's `module.stripTypeScriptTypes` (mode
  `strip`), its relative imports renamed `.ts` → `.js`, and the whitespace left by removed types tidied. The reason:
  a consumer installs this package under `node_modules`, and Node refuses to strip types there
  (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), so oxlint couldn't load `.ts` plugins. Every file was checked
  against upstream by normalising both through `stripTypeScriptTypes` (mode `transform`) and comparing: identical.
- `index.js` registers only the five generic rules above. `effect/index.js` is upstream's, unchanged.
- `shared/` keeps only what the vendored rules import (`scope`, `function-parameters`; `effect/shared/tagged-values`).

To update: copy the new upstream sources, repeat the strip, and rerun `pnpm test` and `pnpm test:real`.

## no-object-parameters on Effect code

`quality/no-object-parameters` (Cloudflare's copy) is **off** in the preset until it has been judged on Effect code
(design P6, decision 17: "test against Effect code"). It's enabled only on the owner's call.

Run on 2026-12-02, with only that rule on (oxlint 1.95.0, @nkzw/oxlint-config 4.1.0):

- `fixtures/clean` (Effect.gen, Effect.sync, a service-free module pair): **0 findings**.
- This package's own `src/` and `test/` (19 files: Effect services, layers, Schema, `Effect.fn`, test layers):
  **0 findings**.
- What it flags: a parameter typed with the broad `object` type (its message: "uses the broad `object` type").
  Object-literal parameter types and destructured options, as in `(options: { readonly retries: number })`, are not
  flagged.

Observation, not the decision: on this code it doesn't fire on idiomatic Effect.
