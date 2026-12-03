import { describe, expect, it } from "@effect/vitest"
import { ConfigProvider, Effect, Layer, Schema } from "effect"
import { HttpServer } from "effect/http"
import { createServer } from "node:net"
import { layer } from "./index.ts"

const decodePort = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))

/** A TCP port nothing listens on right now. */
const freePort = Effect.callback<number>((resume) => {
  const server = createServer()
  server.listen(0, "127.0.0.1", () => {
    const { port } = decodePort(server.address())
    server.close(() => resume(Effect.succeed(port)))
  })
})

describe("server/platform", () => {
  it.effect("with no HOST set, the server listens on 127.0.0.1 only", () =>
    Effect.gen(function*() {
      const port = yield* freePort
      // The provider stands in for the environment: only PORT is set, whatever this machine's HOST is.
      const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ PORT: String(port) }))
      const server = yield* HttpServer.HttpServer.pipe(Effect.provide(layer.pipe(Layer.provide(config))))
      expect(HttpServer.formatAddress(server.address)).toBe(`http://127.0.0.1:${port}`)
    }).pipe(Effect.scoped))
})
