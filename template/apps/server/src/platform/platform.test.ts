import { describe, expect, it } from "@effect/vitest"
import { ConfigProvider, Effect, Exit, Layer, Schema } from "effect"
import { HttpServer } from "effect/http"
import { createServer } from "node:net"
import { HostNotLoopback, layer } from "./index.ts"

const decodePort = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))

/** A TCP port nothing listens on right now. */
const freePort = Effect.callback<number>((resume) => {
  const server = createServer()
  server.listen(0, "127.0.0.1", () => {
    const { port } = decodePort(server.address())
    server.close(() => resume(Effect.succeed(port)))
  })
})

// Codex's sandbox denies every socket, loopback included, and sets this for the commands it runs.
// These tests then skip; outside the sandbox (Stop, the lead's rerun, CI) they run.
const noNetwork = process.env.CODEX_SANDBOX_NETWORK_DISABLED === "1"

describe.skipIf(noNetwork)("server/platform", () => {
  it.effect("with no HOST set, the server listens on 127.0.0.1 only", () =>
    Effect.gen(function*() {
      const port = yield* freePort
      // The provider stands in for the environment: only PORT is set, whatever this machine's HOST is.
      const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ PORT: String(port) }))
      const server = yield* HttpServer.HttpServer.pipe(Effect.provide(layer.pipe(Layer.provide(config))))
      expect(HttpServer.formatAddress(server.address)).toBe(`http://127.0.0.1:${port}`)
    }).pipe(Effect.scoped))

  it.effect("HOST=\" 127.0.0.1\" → the server listens on the trimmed value it checked, 127.0.0.1", () =>
    Effect.gen(function*() {
      const port = yield* freePort
      const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ HOST: " 127.0.0.1", PORT: String(port) }))
      const server = yield* HttpServer.HttpServer.pipe(Effect.provide(layer.pipe(Layer.provide(config))))
      expect(HttpServer.formatAddress(server.address)).toBe(`http://127.0.0.1:${port}`)
    }).pipe(Effect.scoped))

  it.effect("HOST=0.0.0.0 → the server refuses to start: LAN or container serving is the project's own change", () =>
    Effect.gen(function*() {
      const port = yield* freePort
      const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ HOST: "0.0.0.0", PORT: String(port) }))
      const exit = yield* HttpServer.HttpServer.pipe(Effect.provide(layer.pipe(Layer.provide(config))), Effect.exit)
      expect(exit).toStrictEqual(Exit.fail(new HostNotLoopback({ host: "0.0.0.0" })))
    }).pipe(Effect.scoped))
})
