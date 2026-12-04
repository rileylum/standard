---
id: oxlint:anti-slop/no-module-mocking
fix: Replace the module mock with a test layer: provide a fake service from the module's testing/ folder instead of vi.mock.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:anti-slop/no-module-mocking

Vendored from anti-slop (`oxlint/plugins/anti-slop/`, see its UPSTREAM.md).

**What it catches:** `vi.mock`, `vi.doMock`, `jest.mock` and `jest.unstable_mockModule` (decisions 12, 13: tests substitute only through test layers).

**Fix:** Replace the module mock with a test layer: provide a fake service from the module's testing/ folder instead of vi.mock.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop/no-module-mocking --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [cloudflare-config](../../../adr/cloudflare-config.md).
