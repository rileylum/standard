import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { createServer as createHttpServer } from "node:http"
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

/** A server that answers every request with status and an empty body, until the scope closes; returns its port. */
const answeringWith = (status: number) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly port: number; readonly close: () => void }>((resume) => {
      const server = createHttpServer((_request, response) => {
        response.statusCode = status
        response.end()
      })
      server.listen(0, "127.0.0.1", () => {
        const { port } = decodePort(server.address())
        resume(Effect.succeed({ port, close: () => server.close() }))
      })
    }),
    ({ close }) => Effect.sync(close)
  ).pipe(Effect.map(({ port }) => port))

// Codex's sandbox denies every socket, loopback included, and sets this for the commands it runs.
// The tests that open one then skip; outside the sandbox (Stop, the lead's rerun, CI) they run.
const noNetwork = process.env.CODEX_SANDBOX_NETWORK_DISABLED === "1"

const greetAt = (url: string) =>
  Effect.gen(function*() {
    const client = yield* HelloClient
    return yield* Effect.flip(client.greet("probe"))
  }).pipe(Effect.provide(HelloClient.layerAt(url)))

describe("ui/platform", () => {
  it.effect.skipIf(noNetwork)("no server at the URL → \"Can't reach the server.\"", () =>
    Effect.gen(function*() {
      expect(yield* greetAt(`http://127.0.0.1:${yield* deadPort}/rpc`)).toBe("Can't reach the server.")
    }))

  it.effect.skipIf(noNetwork)("a server that answers 413 → \"The server refused the request (413).\"", () =>
    Effect.gen(function*() {
      const port = yield* answeringWith(413)
      expect(yield* greetAt(`http://127.0.0.1:${port}/rpc`)).toBe("The server refused the request (413).")
    }).pipe(Effect.scoped))

  it.effect.skipIf(noNetwork)("a server that answers 500 → \"The server failed (500).\"", () =>
    Effect.gen(function*() {
      const port = yield* answeringWith(500)
      expect(yield* greetAt(`http://127.0.0.1:${port}/rpc`)).toBe("The server failed (500).")
    }).pipe(Effect.scoped))

  it.effect.skipIf(noNetwork)("a proxy's 502 (Vite's, when the server is down) → \"Can't reach the server.\"", () =>
    Effect.gen(function*() {
      const port = yield* answeringWith(502)
      expect(yield* greetAt(`http://127.0.0.1:${port}/rpc`)).toBe("Can't reach the server.")
    }).pipe(Effect.scoped))

  it.effect("any other failure keeps its own message", () =>
    Effect.gen(function*() {
      // Outside a page, a relative URL can't be sent: the request never leaves, so no server is to blame.
      const message = yield* greetAt("/rpc")
      expect(message).not.toBe("Can't reach the server.")
      expect(message).not.toMatch(/^The server (refused|failed)/)
      expect(message).not.toBe("")
    }))
})
