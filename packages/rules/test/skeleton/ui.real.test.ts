import { expect, layer } from "@effect/vitest"
import { Context, Effect, FileSystem, Layer, Schedule } from "effect"
import {
  append,
  check,
  findingsOf,
  freePort,
  git,
  postText,
  realLayer,
  renderSkeleton,
  rulesOf,
  runOnce,
  SKELETON_NAME,
  startProcess
} from "../support/index.ts"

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

  it.effect("pnpm dev's shape: a browser's POST through Vite's proxy reaches the server and gets Hello, probe!", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const serverPort = String(yield* freePort)
      const vitePort = String(yield* freePort)
      // Both are killed when the test's scope closes. Vite gets only PORT, so its proxy aims at its default host.
      yield* startProcess("node", ["apps/server/src/main.ts"], root, { PORT: serverPort })
      yield* startProcess("node_modules/.bin/vite", ["--port", vitePort, "--strictPort"], `${root}/apps/ui`, { PORT: serverPort })
      // What the page's HelloClient sends: its own origin, JSON, to the path its RPC client posts to.
      const browser = { origin: `http://localhost:${vitePort}`, "content-type": "application/json" }
      // One Hello request in RpcSerialization.layerJson's wire format, as the page's client sends it.
      const call = `{"_tag":"Request","id":"0","tag":"Hello","payload":{"name":"probe"},"headers":[]}`
      // Retried while Vite and the server start: until Vite answers, and until its proxy reaches the server.
      const answer = yield* postText(vitePort, { path: "/rpc/", headers: browser, body: call }).pipe(
        Effect.filterOrFail((response) => response.status === 200, (response) => `status ${response.status}`),
        Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 })
      )
      expect(answer.body).toContain("\"greeting\":\"Hello, probe!\"")
    }), 60_000)

  it.effect("a type error in apps/ui/vite.config.ts → ts:type-error (tool configs are type-checked)", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const file = "apps/ui/vite.config.ts"
      yield* Effect.addFinalizer(() => git(root, ["checkout", "--", file]).pipe(Effect.asVoid))
      yield* append(root, file, "export const notANumber: number = \"x\"\n")
      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run).filter((finding) => finding.rule === "type-error").map((finding) => finding.file)).toEqual([file])
      expect(run.code).toBe(1)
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
