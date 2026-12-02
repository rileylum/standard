import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Describes any input. */
export const describeInput = (input: unknown): string => `${input === null ? "null" : "value"}`
