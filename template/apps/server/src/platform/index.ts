import { NodeHttpServer } from "@effect/platform-node"
import { ByteSize, Config, Context, Effect, Layer } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createServer } from "node:http"

/** What the server reads from its environment. */
class ServerConfig extends Context.Service<ServerConfig, {
  readonly host: string
  readonly port: number
}>()("server/platform/ServerConfig") {
  /** HOST, or 127.0.0.1 (this machine only); PORT, or 3000. */
  static readonly layer = Layer.effect(
    ServerConfig,
    Effect.gen(function*() {
      const host = yield* Config.String("HOST").pipe(Config.withDefault("127.0.0.1"))
      const port = yield* Config.Port("PORT").pipe(Config.withDefault(3000))
      return ServerConfig.of({ host, port })
    })
  )
}

/** Node's HTTP server on the configured host and port: platform/ holds the app's adapters to the outside world. */
export const layer = Layer.unwrap(
  Effect.gen(function*() {
    const { host, port } = yield* ServerConfig
    return NodeHttpServer.layer(createServer, { host, port })
  })
).pipe(Layer.provide(ServerConfig.layer))

/** The largest request body the server reads: 1 MiB. */
const MAX_BODY_BYTES = 1024 * 1024

/** Where the RPC endpoint is served. */
const RPC_PATH = "/rpc"

const pathOf = (url: string): string => url.split("?")[0] ?? url

/** The media type of a Content-Type header, without its parameters (application/json; charset=utf-8 → application/json). */
const mediaType = (contentType: string | undefined): string =>
  (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? ""

/** Whether an Origin header names another site than the Host the request was sent to. An absent Origin is not foreign. */
const isForeignOrigin = (origin: string | undefined, host: string | undefined): boolean => {
  if (origin === undefined) {
    return false
  }
  try {
    return new URL(origin).host !== host
  } catch {
    return true
  }
}

/**
 * The server's request policy, for every route: a body is read up to 1 MiB (a larger Content-Length is 413 before
 * the body is read). On /rpc, a Content-Type other than application/json is 415, and an Origin from another site is
 * 403, so a page on another site can't call the server through the browser.
 */
export const requestPolicy = HttpRouter.middleware((app) =>
  Effect.gen(function*() {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (Number(request.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
      return HttpServerResponse.empty({ status: 413 })
    }
    if (pathOf(request.url) === RPC_PATH) {
      if (isForeignOrigin(request.headers.origin, request.headers.host)) {
        return HttpServerResponse.empty({ status: 403 })
      }
      if (mediaType(request.headers["content-type"]) !== "application/json") {
        return HttpServerResponse.empty({ status: 415 })
      }
    }
    return yield* app.pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)))
  }), { global: true })
