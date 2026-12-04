import { expect, layer } from "@effect/vitest"
import { Context, Effect, FileSystem, Layer, Schedule } from "effect"
import {
  append,
  check,
  findingsOf,
  freePort,
  git,
  postStatus,
  read,
  realLayer,
  renderSkeleton,
  rulesOf,
  runOnce,
  runUntilOk,
  SKELETON_NAME,
  skeletonTag,
  startProcess,
  write
} from "../support/index.ts"

/**
 * The template's root, protocol and apps/server, end to end: one project rendered from a tagged clone and installed
 * for real, then checked, tested, served and broken on purpose. The tests share the project and run in order; each
 * puts back what it changes. Test services are left out, so the client's retries run on real time while the server starts.
 */

class Project extends Context.Service<Project, string>()("skeleton-server/Project") {
  static readonly layer = Layer.effect(Project, renderSkeleton())
}

/** Calls Hello over HTTP with the protocol's own RpcClient and prints the greeting. Run directly, never checked. */
const CLIENT = `import { HelloRpcs } from "@${SKELETON_NAME}/protocol"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { RpcClient, RpcSerialization } from "effect/rpc"

const Protocol = RpcClient.layerProtocolHttp({ url: \`http://localhost:\${process.env.PORT}/rpc\` }).pipe(
  Layer.provide([FetchHttpClient.layer, RpcSerialization.layerJson])
)
const program = Effect.gen(function*() {
  const client = yield* RpcClient.make(HelloRpcs)
  const { greeting } = yield* client.Hello({ name: "probe" })
  console.log(greeting)
})
await Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(Protocol)))
`

/** The client sits at apps/server's package root, outside every module, where effect and the protocol resolve. */
const CLIENT_FILE = "apps/server/hello-client.ts"

/**
 * Writes the client, starts the rendered server on a free port and waits until the client gets its greeting (its
 * retries cover the server's start); returns the port. The client file goes when the scope closes, and the server too.
 */
const serveWithClient = (root: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const port = String(yield* freePort)
    yield* write(root, CLIENT_FILE, CLIENT)
    yield* Effect.addFinalizer(() => fs.remove(`${root}/${CLIENT_FILE}`).pipe(Effect.orDie))
    yield* startProcess("node", ["apps/server/src/main.ts"], root, { PORT: port })
    expect(yield* runUntilOk("node", [CLIENT_FILE], root, { PORT: port })).toBe("Hello, probe!\n")
    return port
  })

/** One Hello request in RpcSerialization.layerJson's wire format. */
const HELLO_CALL = `{"_tag":"Request","id":"0","tag":"Hello","payload":{"name":"probe"},"headers":[]}`

/** HOST=::1: the server listens on ::1, and a request there with its own Host is answered. */
const servesOnIpv6Loopback = Effect.gen(function*() {
  const root = yield* Project
  const port = String(yield* freePort)
  yield* startProcess("node", ["apps/server/src/main.ts"], root, { HOST: "::1", PORT: port })
  const own = { "content-type": "application/json", host: `[::1]:${port}` }
  // Retried while the server starts: "closed" until it listens.
  const status = yield* postStatus(port, { address: "::1", path: "/rpc", headers: own, body: HELLO_CALL }).pipe(
    Effect.filterOrFail((answer) => answer !== "closed", () => "not listening yet"),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 })
  )
  expect(status).toBe(200)
})

/** HOST=" 127.0.0.1": the server binds the trimmed value its loopback check read, and answers there. */
const servesOnTrimmedHost = Effect.gen(function*() {
  const root = yield* Project
  const port = String(yield* freePort)
  yield* startProcess("node", ["apps/server/src/main.ts"], root, { HOST: " 127.0.0.1", PORT: port })
  const own = { "content-type": "application/json", host: `127.0.0.1:${port}` }
  // Retried while the server starts: "closed" until it listens.
  const status = yield* postStatus(port, { path: "/rpc", headers: own, body: HELLO_CALL }).pipe(
    Effect.filterOrFail((answer) => answer !== "closed", () => "not listening yet"),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 })
  )
  expect(status).toBe(200)
})

/** HOST=0.0.0.0: the server refuses to start, and says where a project changes that. */
const refusesNonLoopback = Effect.gen(function*() {
  const run = yield* runOnce("node", ["apps/server/src/main.ts"], yield* Project, { HOST: "0.0.0.0", PORT: String(yield* freePort) })
  expect(run.code).not.toBe(0)
  const output = `${run.stdout}${run.stderr}`
  expect(output).toContain("HOST=0.0.0.0 is not loopback")
  expect(output).toContain("Serving on a LAN or in a container is this project's own change")
  expect(output).toContain("apps/server/src/platform/")
})

/** The project pins @standard/rules at the tag it was rendered from, in Copier's answers and in package.json. */
const pinsItsTag = Effect.gen(function*() {
  const root = yield* Project
  const tag = yield* skeletonTag
  expect(yield* read(`${root}/.copier-answers.yml`)).toContain(`_commit: ${tag}\n`)
  const manifest = JSON.parse(yield* read(`${root}/package.json`))
  expect(manifest.devDependencies["@standard/rules"]).toMatch(new RegExp(`#${tag}&path:packages/rules$`))
})

layer(Layer.provideMerge(Project.layer, realLayer), { timeout: "5 minutes", excludeTestServices: true })("the template's server", (it) => {
  it.effect("the project pins @standard/rules at the tag it was rendered from", () => pinsItsTag)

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

  it.effect("the server answers Hello over /rpc: Hello, probe!", () =>
    Effect.gen(function*() {
      yield* serveWithClient(yield* Project)
    }), 60_000)

  it.effect("the server's request policy (P11): 415 on any path, 403 for a foreign Host, and a body limit, while the client still gets its greeting", () =>
    Effect.gen(function*() {
      const root = yield* Project
      // Every call below runs on a server that is up.
      const port = yield* serveWithClient(root)

      const json = { "content-type": "application/json" }
      // Refused before the body is read, so any body will do.
      const call = JSON.stringify({ name: "probe" })
      // What a page on another site can send without a preflight: text/plain, with its own Origin. The router serves
      // the RPC on more than one spelling of its path, so each one is refused.
      const crossSite = { "content-type": "text/plain", origin: "https://evil.example" }
      for (const path of ["/rpc", "/rpc/", "/RPC"]) {
        expect({ path, status: yield* postStatus(port, { path, headers: crossSite, body: call }) }).toEqual({ path, status: 415 })
      }
      // DNS rebinding: the page's own name now points at this machine, so the browser sends it as Host.
      const rebound = { ...json, host: `evil.example:${port}`, origin: `http://evil.example:${port}` }
      expect(yield* postStatus(port, { path: "/rpc/", headers: rebound, body: call })).toBe(403)

      // The allowlist's other names: [::1] (any port) is answered like 127.0.0.1.
      expect(yield* postStatus(port, { path: "/rpc", headers: { ...json, host: `[::1]:${port}` }, body: HELLO_CALL })).toBe(200)

      const big = JSON.stringify({ padding: "x".repeat(2 * 1024 * 1024) })
      expect(yield* postStatus(port, { path: "/rpc", headers: json, body: big })).toBe(413)
      // Without a Content-Length the size shows only while reading: refused, never answered as a success.
      const chunked = yield* postStatus(port, { path: "/rpc", headers: json, body: big, chunked: true })
      expect(chunked === "closed" || chunked >= 400).toBe(true)

      expect(yield* runOnce("node", [CLIENT_FILE], root, { PORT: port })).toMatchObject({ code: 0, stdout: "Hello, probe!\n" })
    }), 60_000)

  it.effect("HOST=::1 → the server listens on ::1, and a request to it with its own Host gets 200", () =>
    servesOnIpv6Loopback, 60_000)

  it.effect("HOST=\" 127.0.0.1\" → the server starts on the trimmed value and a Hello call gets 200", () =>
    servesOnTrimmedHost, 60_000)

  it.effect("HOST=0.0.0.0 → the server exits non-zero: it serves loopback only, and LAN serving is apps/server/src/platform/'s change", () =>
    refusesNonLoopback, 60_000)

  it.effect("server/hello importing server/main → standard:forbidden-dependency", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const file = "apps/server/src/hello/index.ts"
      yield* Effect.addFinalizer(() => git(root, ["checkout", "--", file]).pipe(Effect.asVoid))
      yield* append(root, file, "import \"../main.ts\"\n")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toContain("standard:forbidden-dependency")
      expect(run.code).toBe(1)
    }), 120_000)

  it.effect("the review's probe: apps/server/glue.config.ts re-exports server/platform to server/hello → standard:forbidden-dependency (P12)", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const fs = yield* FileSystem.FileSystem
      const glue = "apps/server/glue.config.ts"
      const file = "apps/server/src/hello/index.ts"
      yield* Effect.addFinalizer(() =>
        fs.remove(`${root}/${glue}`).pipe(Effect.orDie, Effect.andThen(git(root, ["checkout", "--", file])), Effect.asVoid)
      )
      yield* write(root, glue, "export { layer } from \"./src/platform/index.ts\"\n")
      yield* append(root, file, "export { layer } from \"../../glue.config.ts\"\n")
      const run = yield* check(root, ["--format", "json"])
      const forbidden = findingsOf(run).filter((finding) => finding.rule === "forbidden-dependency")
      expect(forbidden.map((finding) => finding.file).sort()).toEqual([glue, file])
      expect(forbidden.every((finding) => finding.fix?.includes("mayUse") === false)).toBe(true)
      expect(run.code).toBe(1)
    }), 120_000)
})
