import { expect, layer } from "@effect/vitest"
import { Context, Effect, FileSystem, Layer } from "effect"
import { append, check, findingsOf, git, realLayer, renderSkeleton, rulesOf, runOnce, SKELETON_NAME } from "../support/index.ts"

/**
 * The template's apps/ui, end to end: one project rendered from a tagged clone and installed for real, then checked
 * with the UI included, tested, built and broken on purpose. The tests share the project and run in order; each puts
 * back what it changes.
 */

class Project extends Context.Service<Project, string>()("skeleton-ui/Project") {
  static readonly layer = Layer.effect(Project, renderSkeleton())
}

layer(Layer.provideMerge(Project.layer, realLayer), { timeout: "5 minutes", excludeTestServices: true })("the template's UI", (it) => {
  it.effect("pnpm check → no errors, and every warning is effect:unstableApiUsage", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* Project, ["--format", "json"])
      const findings = findingsOf(run)
      expect(findings.filter((finding) => finding.severity === "error")).toEqual([])
      expect([...new Set(findings.map((finding) => `${finding.engine}:${finding.rule}`))]).toEqual(
        findings.length === 0 ? [] : ["effect:unstableApiUsage"]
      )
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("pnpm test → exit 0, run once", () =>
    Effect.gen(function*() {
      const run = yield* runOnce("pnpm", ["test"], yield* Project)
      expect(run.stdout).toContain("passed")
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("pnpm build → exit 0, run once, and apps/ui/dist/index.html", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const fs = yield* FileSystem.FileSystem
      expect((yield* runOnce("pnpm", ["build"], root)).code).toBe(0)
      expect(yield* fs.exists(`${root}/apps/ui/dist/index.html`)).toBe(true)
    }), 120_000)

  it.effect(`ui/hello importing @${SKELETON_NAME}/server → fallow:unresolved-import`, () =>
    Effect.gen(function*() {
      const root = yield* Project
      const file = "apps/ui/src/hello/index.ts"
      yield* Effect.addFinalizer(() => git(root, ["checkout", "--", file]).pipe(Effect.asVoid))
      yield* append(root, file, `import "@${SKELETON_NAME}/server"\n`)
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toContain("fallow:unresolved-import")
      expect(run.code).toBe(1)
    }), 120_000)

  it.effect(`ui/hello importing @${SKELETON_NAME}/protocol (not in its mayUse) → standard:forbidden-dependency, by package name`, () =>
    Effect.gen(function*() {
      const root = yield* Project
      const file = "apps/ui/src/hello/index.ts"
      yield* Effect.addFinalizer(() => git(root, ["checkout", "--", file]).pipe(Effect.asVoid))
      yield* append(root, file, `import "@${SKELETON_NAME}/protocol"\n`)
      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run).filter((finding) => finding.rule === "forbidden-dependency").map((finding) => finding.file))
        .toEqual([file])
      expect(run.code).toBe(1)
    }), 120_000)
})
