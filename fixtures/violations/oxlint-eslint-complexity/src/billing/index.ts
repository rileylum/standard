import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Names a weekday number; one branch per case keeps complexity above the limit. */
export const dayName = (day: number): string => {
  if (day === 0) {
    return "day 0"
  }
  if (day === 1) {
    return "day 1"
  }
  if (day === 2) {
    return "day 2"
  }
  if (day === 3) {
    return "day 3"
  }
  if (day === 4) {
    return "day 4"
  }
  if (day === 5) {
    return "day 5"
  }
  if (day === 6) {
    return "day 6"
  }
  if (day === 7) {
    return "day 7"
  }
  if (day === 8) {
    return "day 8"
  }
  if (day === 9) {
    return "day 9"
  }
  if (day === 10) {
    return "day 10"
  }
  if (day === 11) {
    return "day 11"
  }
  if (day === 12) {
    return "day 12"
  }
  return "unknown"
}
