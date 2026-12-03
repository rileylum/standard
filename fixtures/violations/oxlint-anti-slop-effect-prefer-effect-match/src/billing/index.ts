import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** The currency symbol for a code. */
export const symbol = (code: string): string => (code === "EUR" ? "€" : code === "GBP" ? "£" : "$")
