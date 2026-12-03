---
id: standard:untyped-file
fix: TypeScript doesn't check this file: widen tsconfig.json's include or remove the exclude that drops it, and for JavaScript set checkJs (or start the file with // @ts-check).
adr: effect-stack
since: 0.1.0
---

# standard:untyped-file

Reported on each TypeScript or JavaScript file in a module (a path `standard.json` declares) that git sees but
TypeScript doesn't type-check through `tsconfig.json`, with no line.

**What it catches:** `check` type-checks the project and runs the Effect diagnostics through its `tsconfig.json`.
Both check the files that config takes as its own: the list `tsc --showConfig` prints after `include`, `exclude` and
`files`. A module file outside that list isn't type-checked, and effect-tsgo doesn't check it even when another file
imports it, so its type errors and Effect errors would never be reported. `.ts`, `.mts`, `.cts`, `.d.ts`, `.js`,
`.mjs` and `.cjs` files count; `.tsx` and `.jsx` files are `standard:unsupported-file` instead.

A JavaScript file counts as checked only when TypeScript type-checks it: the resolved config has `checkJs: true`, or
the file's leading comments hold `// @ts-check`. `allowJs` alone takes the file into the program without checking
anything in it, so it doesn't count.

A folder its module lists under `vendored` in `standard.json` (code copied from upstream as it is) is exempt: see
[vendored-code](../../adr/vendored-code.md). Every other rule still applies to it.

**Examples:** `src/billing/index.ts is in module billing, but tsconfig.json leaves it out, so TypeScript and the Effect diagnostics don't check it.`
`src/billing/legacy.js is in module billing. tsconfig.json takes it, but TypeScript type-checks JavaScript only with checkJs, so TypeScript and the Effect diagnostics don't check it. Set "checkJs": true in tsconfig.json, or start the file with // @ts-check.`

**Fix:** widen `tsconfig.json`'s `include` so it covers the module, or remove the `exclude` entry that drops the file.
A JavaScript file also needs `allowJs` and `checkJs` (or `// @ts-check` at its top), and must type-check. Tests count too: a project that keeps a separate build config without tests
still type-checks them through `tsconfig.json`.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
