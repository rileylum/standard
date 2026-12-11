import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { append, check, commitAll, copyFixture, findingsOf, git, realLayer, write } from "../support/index.ts"
import type { Run } from "../support/index.ts"

/**
 * The check binary, end to end, on fixtures/workspace-configs: a pnpm workspace whose package apps/web has a
 * vite.config.ts at its root, which R23 exempts from standard:unmapped-file as it does tool configs at the project root.
 */

/** Each finding as its rule id and file. */
const placed = (run: Run) => findingsOf(run).map((finding) => [`${finding.engine}:${finding.rule}`, finding.file])

const UNMAPPED_WEB_CONFIG = [["standard:unmapped-file", "apps/web/vite.config.ts"]]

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

  it.effect("packages: [apps/*, \"!apps/{web,mobile}\"] → the brace exclusion holds: apps/web/vite.config.ts is unmapped", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "pnpm-workspace.yaml", "packages:\n  - apps/*\n  - \"!apps/{web,mobile}\"\n")
      const run = yield* check(root, ["--format", "json"])
      expect(placed(run)).toEqual(UNMAPPED_WEB_CONFIG)
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("packages: [\"apps/{web,mobile}\"] → a brace group includes apps/web: exempt", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "pnpm-workspace.yaml", "packages: [\"apps/{web,mobile}\"]\n")
      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("--affected, only pnpm-workspace.yaml changed (apps/web dropped) → the whole project: the config is reported", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      yield* write(root, "pnpm-workspace.yaml", "packages: [apps/*, \"!apps/web\"]\n")
      yield* commitAll(root, "drop apps/web from the workspace")
      const run = yield* check(root, ["--affected", "--format", "json"])
      expect(placed(run)).toEqual(UNMAPPED_WEB_CONFIG)
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a printed unmapped-file fix names the package-root exemption for tool configs", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "apps/web/tools/vite.config.ts", "export default {}\n")
      const [finding] = findingsOf(yield* check(root, ["--format", "json"]))
      expect(finding?.fix).toContain("a workspace package's root")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

/** packages: as pnpm reads it but the old line reader didn't, read with the yaml package; and one pnpm refuses. */
describe("packages: read as YAML", () => {
  for (const [written, yaml] of [
    ["a flow list over several lines", "packages: [\n  apps/*\n]\n"],
    ["a flow list with an inline comment", "packages: [apps/* # inline\n]\n"],
    ["a flow list over several lines with a comment line", "packages: [\n  # the apps\n  apps/*\n]\n"],
    ["an alias of an anchored list", "base: &b\n  - apps/*\npackages: *b\n"]
  ] as const) {
    it.effect(`packages: as ${written} → the same exemption: no findings, exit 0`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture("workspace-configs")
        yield* write(root, "pnpm-workspace.yaml", yaml)
        const run = yield* check(root, ["--format", "json"])
        expect(run.stderr).toBe("")
        expect(findingsOf(run)).toEqual([])
        expect(run.code).toBe(0)
      }).pipe(Effect.scoped, Effect.provide(realLayer)))
  }

  it.effect("packages: apps/* (not a list) → standard:unreadable-workspace error at line 1, and the config is unmapped", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "pnpm-workspace.yaml", "packages: apps/*\n")
      const run = yield* check(root, ["--format", "json"])
      expect(placed(run)).toEqual([
        ...UNMAPPED_WEB_CONFIG,
        ["standard:unreadable-workspace", "pnpm-workspace.yaml"]
      ])
      const unreadable = findingsOf(run).filter((finding) => finding.rule === "unreadable-workspace")
      expect(unreadable).toHaveLength(1)
      expect(unreadable[0]).toMatchObject({ severity: "error", line: 1 })
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a glob the matcher can't read (\"!apps/[w]eb\") → no package root is exempt, and the glob is named as a warning", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "pnpm-workspace.yaml", "packages:\n  - apps/*\n  - \"!apps/[w]eb\"\n")
      const run = yield* check(root, ["--format", "json"])
      expect(placed(run)).toEqual([
        ...UNMAPPED_WEB_CONFIG,
        ["standard:unreadable-workspace", "pnpm-workspace.yaml"]
      ])
      const named = findingsOf(run).find((finding) => finding.rule === "unreadable-workspace")
      expect(named).toMatchObject({ severity: "warning", line: 3 })
      // check reads the leading ! and not the class ([w]), so the message and the fix count the ! as read.
      expect(named?.message).toBe(
        "check can't match this packages: glob (it reads *, ?, **, {a,b} and a leading !), so it exempts no package " +
          "root's *.config.* files: !apps/[w]eb"
      )
      expect(named?.fix).toBe(
        "Write the glob with *, ?, **, {a,b} and a leading ! only, or leave the configs reported as unmapped."
      )
      // The error shown in full is the config's, so its fix points to the warning.
      const unmapped = findingsOf(run).find((finding) => finding.rule === "unmapped-file")
      expect(unmapped?.fix).toContain("or a packages: glob check can't match; see --warnings.")
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

/**
 * P12: the exempt tool configs are a zone of their own that no module may use and that may use no module. The probe
 * from review: a config at a package root re-exports a module the importer may not use.
 */
describe("the tool-config zone (P12)", () => {
  it.effect("apps/web/glue.config.ts re-exports src/platform, and web imports it → standard:forbidden-dependency both ways", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "apps/web/glue.config.ts", "export { readEnv } from \"../../src/platform/index.ts\"\n")
      yield* append(root, "apps/web/src/index.ts", "export { readEnv } from \"../glue.config.ts\"\n")
      const run = yield* check(root, ["--format", "json"])
      const forbidden = findingsOf(run).filter((finding) => finding.rule === "forbidden-dependency")
      expect(forbidden.map((finding) => finding.file).sort()).toEqual(["apps/web/glue.config.ts", "apps/web/src/index.ts"])
      for (const finding of forbidden) {
        expect(finding.engine).toBe("standard")
        expect(finding.fix).not.toContain("mayUse")
      }
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a tool config importing a package from npm (effect) → still clean", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("workspace-configs")
      yield* write(root, "apps/web/vite.config.ts", "import { Effect } from \"effect\"\n\nexport default { run: Effect.void }\n")
      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
