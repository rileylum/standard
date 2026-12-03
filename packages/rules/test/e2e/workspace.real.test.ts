import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { check, copyFixture, findingsOf, realLayer, write } from "../support/index.ts"
import type { Run } from "../support/index.ts"

/**
 * The check binary, end to end, on fixtures/workspace-configs: a pnpm workspace whose package apps/web has a
 * vite.config.ts at its root, which R23 exempts from standard:unmapped-file as it does tool configs at the project root.
 */

/** Each finding as its rule id and file. */
const placed = (run: Run) => findingsOf(run).map((finding) => [`${finding.engine}:${finding.rule}`, finding.file])

describe("tool configs at a workspace package's root (R23)", () => {
  it.effect("workspace-configs: apps/web/vite.config.ts under packages: [apps/*] → exit 0, no findings", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("workspace-configs"), ["--format", "json"])
      expect(run.stderr).toBe("")
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a config deeper in the package, apps/web/tools/vite.config.ts → exactly standard:unmapped-file on it", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "apps/web/tools/vite.config.ts", "export default {}\n")
      const run = yield* check(root, ["--format", "json"])
      expect(placed(run)).toEqual([
        ["standard:unmapped-file", "apps/web/tools/vite.config.ts"]
      ])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("packages: as a block sequence → the same exemption", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "pnpm-workspace.yaml", "packages:\n  - \"apps/*\" # the apps\n")
      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("no pnpm-workspace.yaml → apps/web/vite.config.ts is standard:unmapped-file, as before", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      const fs = yield* FileSystem.FileSystem
      yield* fs.remove(`${root}/pnpm-workspace.yaml`)
      const run = yield* check(root, ["--format", "json"])
      expect(placed(run)).toEqual([
        ["standard:unmapped-file", "apps/web/vite.config.ts"]
      ])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
