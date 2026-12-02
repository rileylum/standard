---
id: standard:forbidden-dependency
fix: Depend on an allowed module instead; if the module really needs the other, the design must add the edge in a map slice.
adr: context-map
since: 0.1.0
---

# standard:forbidden-dependency

An import crosses a module boundary that `standard.json` doesn't allow. Each finding carries a fix for its case:

- **A module imports a module not in its `mayUse`:** `billing imports ledger, which standard.json does not allow.`
  Depend on an allowed module instead. If billing really needs ledger, that is a new edge: the design adds it in a
  map slice, and you approve it at Gate 1. Don't add the edge yourself.
- **An allowed module, but not its public entry:** `billing imports src/ledger/internal.ts, which is internal to
  ledger; only src/ledger/index.ts is public.` Import from the module's `index.ts`; if it lacks what you need, the
  owning module exports it there.
- **A test reaches past its module's entry:** a module's tests may import only its own `index.ts`, its own
  `testing/` folder, and the `testing/` test layers of the modules it may use. Test through `index.ts`, and substitute
  other modules only through test layers.
- **Production code imports another module's `testing/`:** test helpers are for that module's own tests.

**Baselinable:** No. Widening the map is a design decision, not a debt to carry.

**Why:** [context-map](../../adr/context-map.md).
