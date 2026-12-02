import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Calls the global fetch instead of going through platform/. */
export const ping: Effect.Effect<number> = Effect.promise(() => fetch("https://example.invalid").then((response) => response.status))
