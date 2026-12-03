import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { createServer } from "node:net"
import { HelloClient } from "./index.ts"

const decodePort = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))

/** A TCP port nothing listens on right now: a dead server. */
const deadPort = Effect.callback<number>((resume) => {
  const server = createServer()
  server.listen(0, "127.0.0.1", () => {
    const { port } = decodePort(server.address())
    server.close(() => resume(Effect.succeed(port)))
  })
})

const greetAt = (url: string) =>
  Effect.gen(function*() {
    const client = yield* HelloClient
    return yield* Effect.flip(client.greet("probe"))
  }).pipe(Effect.provide(HelloClient.layerAt(url)))

describe("ui/platform", () => {
  it.effect("no server at the URL → \"Can't reach the server.\"", () =>
    Effect.gen(function*() {
      expect(yield* greetAt(`http://127.0.0.1:${yield* deadPort}/rpc`)).toBe("Can't reach the server.")
    }))

  it.effect("any other failure keeps its own message", () =>
    Effect.gen(function*() {
      // Outside a page, a relative URL can't be sent: the request never leaves, so no server is to blame.
      const message = yield* greetAt("/rpc")
      expect(message).not.toBe("Can't reach the server.")
      expect(message).not.toBe("")
    }))
})
