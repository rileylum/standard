import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { check, copyFixture, findingsOf, realLayer, write } from "../support/index.ts"

/**
 * The built check binary on fixtures/workspace-configs (apps/web holds a vite.config.ts at its root), with packages:
 * globs past check's caps. main built every {a,b} expansion first, twice, and node aborted at about 22 groups.
 */

const GROUPS_22 = `apps/${"{a,b}".repeat(22)}`

describe("packages: globs past the caps (package-glob-cost)", () => {
  it.effect("22 {a,b} groups → exit 1, one \"too many expansions\" warning, and the root config unmapped, in under 10 s", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "pnpm-workspace.yaml", `packages:\n  - apps/*\n  - "${GROUPS_22}"\n`)
      const start = performance.now()
      const run = yield* check(root, ["--format", "json"])
      const ms = performance.now() - start
      expect(findingsOf(run).map((finding) => [`${finding.engine}:${finding.rule}`, finding.file])).toEqual([
        ["standard:unmapped-file", "apps/web/vite.config.ts"],
        ["standard:unreadable-workspace", "pnpm-workspace.yaml"]
      ])
      const named = findingsOf(run).find((finding) => finding.rule === "unreadable-workspace")
      expect(named).toMatchObject({ severity: "warning", line: 3 })
      expect(named?.message).toBe(
        "the file's packages: globs expand to more than check reads (8 192 globs in all, counting each {a,b} group's " +
          `options multiplied out), and this one takes it past, so it exempts no package root's *.config.* files: ${GROUPS_22}`
      )
      expect(named?.fix).toBe(
        "Write the glob with *, ?, **, {a,b} and a leading ! only, keep each glob to at most 1 024 characters " +
          "and the file's expansions to at most 8 192, or leave the configs reported as unmapped. Until then, the " +
          "standard:unmapped-file errors for configs at a package's root come from this warning."
      )
      expect(run.code).toBe(1)
      expect(ms).toBeLessThan(10_000)
    }).pipe(Effect.scoped, Effect.provide(realLayer)), 60_000)

  it.effect("the honest fixture, packages: [apps/*] → exit 0, no findings, as on main", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("workspace-configs"), ["--format", "json"])
      expect(run.stderr).toBe("")
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)), 60_000)
})
