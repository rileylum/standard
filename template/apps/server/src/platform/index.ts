import { NodeHttpServer } from "@effect/platform-node"
import { ByteSize, Config, Context, Data, Effect, Layer } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createServer } from "node:http"

/** The hosts the server may listen on: this machine's loopback, and nothing else. */
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"]

/** HOST names an address other than loopback: the server refuses to start. */
export class HostNotLoopback extends Data.TaggedError("HostNotLoopback")<{ readonly host: string }> {
  override get message(): string {
    return `HOST=${this.host} is not loopback. This server serves this machine only: HOST must be localhost, ` +
      "127.0.0.1 or ::1. Serving on a LAN or in a container is this project's own change: make it in " +
      "apps/server/src/platform/, where the bind address and the Host check live."
  }
}

/** What the server reads from its environment. */
class ServerConfig extends Context.Service<ServerConfig, {
  readonly host: string
  readonly port: number
}>()("server/platform/ServerConfig") {
  /** HOST, trimmed and lower-cased, or 127.0.0.1; any HOST but localhost, 127.0.0.1 or ::1 fails with HostNotLoopback. PORT, or 3000. */
  static readonly layer = Layer.effect(
    ServerConfig,
    Effect.gen(function*() {
      const raw = yield* Config.String("HOST").pipe(Config.withDefault("127.0.0.1"))
      // The value checked is the value bound: " 127.0.0.1" and "LOCALHOST" bind as 127.0.0.1 and localhost.
      const host = raw.trim().toLowerCase()
      if (!LOOPBACK_HOSTS.includes(host)) {
        return yield* new HostNotLoopback({ host: raw })
      }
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
 * - a Host other than localhost, 127.0.0.1 or [::1] (any port) is 403, so a page that rebinds its own name to this
 *   machine (DNS rebinding) can't reach the server. It reads a header the client sets: a guard against DNS rebinding,
 *   not access control, which is why the server listens on loopback only;
 * - a POST whose Content-Type isn't application/json is 415, so a page on another site can't send one: a browser
 *   sends that type across sites only after a preflight, which this server never grants;
 * - a body is read up to 1 MiB, and a larger Content-Length is 413 before the body is read.
 */
export const requestPolicy = HttpRouter.middleware(
  Effect.sync(() => {
    // HOST is one of these (ServerConfig refuses any other), so the Host check needs no config of its own.
    const allowedHosts = new Set(LOOPBACK_HOSTS.map(hostName))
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
)
