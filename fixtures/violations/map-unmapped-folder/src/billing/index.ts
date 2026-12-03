import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"
import { title } from "../reports/summary.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(title(name ?? "world"))
})
