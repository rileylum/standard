# ADR: Effect's unstable APIs, accepted

Status: accepted · Since: 0.2.0

## Context

`pnpm check` warns with `effect:unstableApiUsage` on every use of an API Effect marks unstable, and its fix says to use a
stable API instead or to record the dependency in an ADR. This project's server and UI are built on Effect APIs that
have no stable alternative in the `effect` version it pins:

- `effect/rpc`: the RPCs between the apps (`Rpc`, `RpcGroup`, `RpcServer`, `RpcClient`, `RpcClientError`, `RpcSerialization`,
  `RpcTest`), and what the protocol's wire test reads or makes of them (`RpcSchema`, `RpcMiddleware`);
- `effect/ui`: the UI (`Html`, `BrowserHost`, `Component`, `Command`, `UiSchema`, `View` and their testing modules);
- `effect/http`: the HTTP server and client under the RPCs (`HttpRouter`, `HttpServer`, `HttpServerRequest`,
  `HttpServerResponse`, `HttpIncomingMessage`, `HttpClient`, `FetchHttpClient`);
- `effect/ByteSize`: the server's 1 MiB body limit;
- `effect/Arbitrary`: the protocol's wire test, which asks whether a Schema can generate values (`schema`), and whose
  calibration checks its properties itself (`checkEffect`, `formatCheckFailure`);
- `@effect/platform-node`: Node's HTTP server and runtime (`NodeHttpServer`, `NodeRuntime`);
- `@effect/vitest`: the tests (`it`, `layer`).

## Decision

These modules are accepted as dependencies, with their warnings. `effect` and `@effect/*` are pinned exactly, so an
unstable API changes only when the pin moves, through `copier update` or a deliberate bump.

## Consequences

- A fresh project prints these warnings, and they don't fail `check`. They are not to be fixed by replacing the APIs.
- Each pin bump can break code that uses them: read Effect's changelog for those modules before moving it.
- A new unstable module outside this list is a new decision: add it here, or use a stable API.
