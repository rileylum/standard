---
id: standard:forbidden-dependency
fix: Depend on an allowed module instead; if the module really needs the other, add the edge to standard.json's mayUse, which is a reviewed change to the map.
adr: context-map
since: 0.1.0
---

# standard:forbidden-dependency

An import crosses a module boundary that `standard.json` doesn't allow. Each finding carries a fix for its case:

- **A module imports a module not in its `mayUse`:** `billing imports ledger, which standard.json does not allow.`
  Depend on an allowed module instead. If billing really needs ledger, that is a new edge: add `ledger` to
  `billing.mayUse` in `standard.json`, as a change of its own that the team reviews. Don't widen the map in passing
  to make an import pass.
- **An allowed module, but not its public entry:** `billing imports src/ledger/internal.ts, which is internal to
  ledger; only src/ledger/index.ts is public.` Import from the module's `index.ts`; if it lacks what you need, the
  owning module exports it there.
- **A test reaches past its module's entry:** a module's tests (its `*.test.*` and `*.spec.*` files) may import only
  its own `index.ts`, its own `testing/` folder, and the `testing/` test layers of the modules it may use. Test through `index.ts`, and substitute
  other modules only through test layers.
- **Production code imports another module's `testing/`:** test helpers are for that module's own tests.
- **A tool config is on either side:** an exempt `*.config.*` (at the project root or a workspace package's root) is
  in no module and no `mayUse` can name it. A module may not import one, and one may not import a module; packages
  from npm are fine. Move the shared code into a module, and import it from there; don't widen the map for it.

**Baselinable:** No. Widening the map is a reviewed change to `standard.json`, not a debt to carry.

**Why:** [context-map](../../adr/context-map.md).
