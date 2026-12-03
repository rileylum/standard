import { NodeHttpServer } from "@effect/platform-node"
import { Config, Context, Effect, Layer } from "effect"
import { createServer } from "node:http"

/** What the server reads from its environment. */
class ServerConfig extends Context.Service<ServerConfig, {
  readonly port: number
}>()("server/platform/ServerConfig") {
  /** PORT, or 3000. */
  static readonly layer = Layer.effect(
    ServerConfig,
    Effect.gen(function*() {
      const port = yield* Config.Port("PORT").pipe(Config.withDefault(3000))
      return ServerConfig.of({ port })
    })
  )
}

/** Node's HTTP server on the configured port: platform/ is the only module that reaches Node. */
export const layer = Layer.unwrap(
  Effect.gen(function*() {
    const { port } = yield* ServerConfig
    return NodeHttpServer.layer(createServer, { port })
  })
).pipe(Layer.provide(ServerConfig.layer))
