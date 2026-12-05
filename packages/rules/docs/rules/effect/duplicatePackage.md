---
id: effect:duplicatePackage
fix: Install one version of each Effect package: align the versions in package.json and reinstall.
adr: effect-stack
since: 0.1.0
---

# effect:duplicatePackage

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when multiple versions of an Effect-related package are detected in the program.

**Fix:** Install one version of each Effect package: align the versions in package.json and reinstall.

**Baselinable:** Yes: `check --save-baseline --rule effect:duplicatePackage --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
