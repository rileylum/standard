import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Logs a farewell straight to the console instead of through platform/. */
export const farewell: Effect.Effect<void> = Effect.sync(() => {
  console.log("bye")
})
