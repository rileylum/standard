import { expect, layer } from "@effect/vitest"
import { Context, Effect, FileSystem, Layer, Schedule } from "effect"
import {
  append,
  check,
  findingsOf,
  freePort,
  git,
  ipv6Loopback,
  postText,
  realLayer,
  renderSkeleton,
  rulesOf,
  runOnce,
  SKELETON_NAME,
  startProcess,
  write
} from "../support/index.ts"

/**
 * The template's apps/ui, end to end: one project rendered from a tagged clone and installed for real, then checked
 * with the UI included, tested, built and broken on purpose. The tests share the project and run in order; each puts
 * back what it changes.
 */

class Project extends Context.Service<Project, string>()("skeleton-ui/Project") {
  static readonly layer = Layer.effect(Project, renderSkeleton())
}

/** One Hello request in RpcSerialization.layerJson's wire format, as the page's client sends it. */
const HELLO_CALL = `{"_tag":"Request","id":"0","tag":"Hello","payload":{"name":"probe"},"headers":[]}`

/**
 * Starts the rendered server and Vite (node_modules/.bin/vite, so the finaliser kills Vite itself) with env on free
 * ports, both killed when the scope closes, and returns Vite's port once its proxy has reached the server.
 */
const serveThroughVite = (env: Record<string, string>) =>
  Effect.gen(function*() {
    const root = yield* Project
    const serverPort = String(yield* freePort)
    const vitePort = String(yield* freePort)
    // Vite gets only HOST (when set) and PORT, so its proxy aims at where the server listens.
    yield* startProcess("node", ["apps/server/src/main.ts"], root, { ...env, PORT: serverPort })
    yield* startProcess("node_modules/.bin/vite", ["--port", vitePort, "--strictPort"], `${root}/apps/ui`, { ...env, PORT: serverPort })
    const answer = yield* greetViaVite(vitePort).pipe(
      Effect.filterOrFail((response) => response.status === 200, (response) => `status ${response.status}`),
      Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 })
    )
    return { vitePort, answer }
  })

/** What the page's HelloClient sends: its own origin, JSON, to the path its RPC client posts to. */
const greetViaVite = (vitePort: string) =>
  postText(vitePort, {
    path: "/rpc/",
    headers: { origin: `http://localhost:${vitePort}`, "content-type": "application/json" },
    body: HELLO_CALL
  })

const greetsThroughVite = (env: Record<string, string>) =>
  Effect.gen(function*() {
    const { answer } = yield* serveThroughVite(env)
    expect(answer.body).toContain("\"greeting\":\"Hello, probe!\"")
  })

/** A page on another localhost origin asks to POST JSON to the RPC: no CORS grant, while the page's own POST works. */
const refusesForeignPreflight = Effect.gen(function*() {
  const { vitePort } = yield* serveThroughVite({})
  const preflight = yield* postText(vitePort, {
    method: "OPTIONS",
    path: "/rpc/",
    headers: {
      origin: "http://evil.localhost",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type"
    },
    body: ""
  })
  expect(preflight.headers["access-control-allow-origin"]).toBeUndefined()
  const own = yield* greetViaVite(vitePort)
  expect(own.body).toContain("\"greeting\":\"Hello, probe!\"")
})

/** Vitest's summary line for the run's tests (uncoloured: runOnce sets NO_COLOR=1), trimmed. */
const testsLine = (stdout: string): string | undefined =>
  stdout.split("\n").map((line) => line.trim()).find((line) => line.startsWith("Tests "))

/** Each config gets one type error at a package root: check names exactly that file, and exits 1. */
const typeChecksToolConfigs = Effect.gen(function*() {
  const root = yield* Project
  const fs = yield* FileSystem.FileSystem
  const typeError = "export const notANumber: number = \"x\"\n"
  const existing = "apps/ui/vite.config.ts"
  for (const file of [existing, "protocol/probe.config.ts", "apps/ui/probe.config.mts"]) {
    const restore = file === existing
      ? git(root, ["checkout", "--", file]).pipe(Effect.asVoid)
      : fs.remove(`${root}/${file}`).pipe(Effect.orDie)
    yield* file === existing ? append(root, file, typeError) : write(root, file, typeError)
    // Put back before the expectations, so a failing one still leaves the project as it was.
    const run = yield* check(root, ["--format", "json"]).pipe(Effect.ensuring(restore))
    const errors = findingsOf(run).filter((finding) => finding.rule === "type-error").map((finding) => finding.file)
    expect({ file, errors }).toEqual({ file, errors: [file] })
    expect(run.code).toBe(1)
  }
})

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

  it.effect("pnpm test → exit 0, run once, all 18 tests run (CODEX_SANDBOX_NETWORK_DISABLED scrubbed)", () =>
    Effect.gen(function*() {
      const run = yield* runOnce("pnpm", ["test"], yield* Project)
      expect(testsLine(run.stdout)).toBe("Tests  18 passed (18)")
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("pnpm test with CODEX_SANDBOX_NETWORK_DISABLED=1 (Codex's sandbox) → the 7 socket tests skip, exit 0", () =>
    Effect.gen(function*() {
      const run = yield* runOnce("pnpm", ["test"], yield* Project, { CODEX_SANDBOX_NETWORK_DISABLED: "1" })
      expect(testsLine(run.stdout)).toBe("Tests  11 passed | 7 skipped (18)")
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
    greetsThroughVite({}), 60_000)

  it.effect.skipIf(!ipv6Loopback)(
    "HOST=::1 for both: Vite's proxy aims at http://[::1]:<port>, and the page still gets Hello, probe! (skipped without an IPv6 loopback)",
    () =>
    greetsThroughVite({ HOST: "::1" }), 60_000)

  it.effect("Vite answers no CORS preflight: another localhost origin gets no Access-Control-Allow-Origin", () =>
    refusesForeignPreflight, 60_000)

  it.effect("a type error in a tool config at a package root → ts:type-error, for .ts and .mts (tool configs are type-checked)", () =>
    typeChecksToolConfigs, 240_000)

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
