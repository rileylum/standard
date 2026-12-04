---
id: oxlint:anti-slop-effect/no-service-constructor-imports
fix: Don't import make<Service> into runtime code: yield the service from context and provide its Layer at the composition root.
adr: effect-v4-only
since: 0.1.0
---

# oxlint:anti-slop-effect/no-service-constructor-imports

Vendored from anti-slop's Effect plugin.

**What it catches:** a project-local `make<Name>` import outside test files.

**Fix:** Don't import make<Service> into runtime code: yield the service from context and provide its Layer at the composition root.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop-effect/no-service-constructor-imports --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [effect-v4-only](../../../adr/effect-v4-only.md).
