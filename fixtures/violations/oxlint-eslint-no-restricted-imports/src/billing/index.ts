import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"
import { execFile } from "node:child_process"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Hands out the process spawner outside platform/. */
export const spawn = execFile
