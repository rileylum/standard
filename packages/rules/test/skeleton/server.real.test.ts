import { expect, layer } from "@effect/vitest"
import { Context, Effect, FileSystem, Layer } from "effect"
import {
  append,
  check,
  findingsOf,
  freePort,
  git,
  read,
  realLayer,
  renderSkeleton,
  rulesOf,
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

layer(Layer.provideMerge(Project.layer, realLayer), { timeout: "5 minutes", excludeTestServices: true })("the template's server", (it) => {
  it.effect("the project pins @standard/rules at the tag it was rendered from", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const tag = yield* skeletonTag
      expect(yield* read(`${root}/.copier-answers.yml`)).toContain(`_commit: ${tag}\n`)
      const manifest = JSON.parse(yield* read(`${root}/package.json`))
      expect(manifest.devDependencies["@standard/rules"]).toMatch(new RegExp(`#${tag}&path:packages/rules$`))
    }))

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

  it.effect("pnpm test → exit 0", () =>
    Effect.gen(function*() {
      const output = yield* runUntilOk("pnpm", ["test"], yield* Project, {})
      expect(output).toContain("passed")
    }), 120_000)

  it.effect("the server answers Hello over /rpc: Hello, probe!", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const fs = yield* FileSystem.FileSystem
      const port = String(yield* freePort)
      yield* write(root, CLIENT_FILE, CLIENT)
      yield* Effect.addFinalizer(() => fs.remove(`${root}/${CLIENT_FILE}`).pipe(Effect.orDie))
      yield* startProcess("node", ["apps/server/src/main.ts"], root, { PORT: port })
      const stdout = yield* runUntilOk("node", [CLIENT_FILE], root, { PORT: port })
      expect(stdout).toBe("Hello, probe!\n")
    }), 60_000)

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
})
