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

/** The media type of a Content-Type header, without its parameters (application/json; charset=utf-8 → application/json). */
const mediaType = (contentType: string | undefined): string =>
  (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? ""

/** A host name as it appears in a Host header: lower case, and an IPv6 address in brackets (::1 → [::1]). */
const hostName = (host: string): string => {
  const name = host.trim().toLowerCase()
  return name.includes(":") && !name.startsWith("[") ? `[${name}]` : name
}

/** The name in a Host header, without its port (localhost:3000 → localhost, [::1]:3000 → [::1]). */
const nameOfHost = (header: string | undefined): string | undefined => {
  if (header === undefined) {
    return undefined
  }
  const host = header.trim().toLowerCase()
  if (host.startsWith("[")) {
    return host.slice(0, host.indexOf("]") + 1)
  }
  return host.split(":")[0]
}

/**
 * The server's request policy, for every route and every path:
 * - a Host other than localhost, 127.0.0.1, [::1] or the configured HOST (any port) is 403, so a page that rebinds its
 *   own name to this machine (DNS rebinding) can't reach the server;
 * - a POST whose Content-Type isn't application/json is 415, so a page on another site can't send one: a browser
 *   sends that type across sites only after a preflight, which this server never grants;
 * - a body is read up to 1 MiB, and a larger Content-Length is 413 before the body is read.
 */
export const requestPolicy = HttpRouter.middleware(
  Effect.gen(function*() {
    const { host } = yield* ServerConfig
    const allowedHosts = new Set(["localhost", "127.0.0.1", "[::1]", hostName(host)])
    return (app) =>
      Effect.gen(function*() {
        const request = yield* HttpServerRequest.HttpServerRequest
        const name = nameOfHost(request.headers.host)
        if (name === undefined || !allowedHosts.has(name)) {
          return HttpServerResponse.empty({ status: 403 })
        }
        if (Number(request.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
          return HttpServerResponse.empty({ status: 413 })
        }
        if (request.method === "POST" && mediaType(request.headers["content-type"]) !== "application/json") {
          return HttpServerResponse.empty({ status: 415 })
        }
        return yield* app.pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)))
      })
  }),
  { global: true }
).pipe(Layer.provide(ServerConfig.layer))
