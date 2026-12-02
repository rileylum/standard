import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Counts nested matches; five nested blocks exceed max-depth 4. */
export const countDeep = (rows: ReadonlyArray<ReadonlyArray<number>>): number => {
  let count = 0
  for (const row of rows) {
    for (const cell of row) {
      if (cell > 0) {
        if (cell < 100) {
          if (cell % 2 === 0) {
            count += 1
          }
        }
      }
    }
  }
  return count
}
