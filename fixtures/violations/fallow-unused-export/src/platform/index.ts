import { Effect } from "effect"

/** Reads one environment variable; platform/ is the only module allowed to touch process.env. */
export const readEnv = (name: string): Effect.Effect<string | undefined> => Effect.sync(() => process.env[name])

/** Writes one line to stdout; platform/ is the only module allowed to use console. */
export const logLine = (line: string): Effect.Effect<void> =>
  Effect.sync(() => {
    console.log(line)
  })

/** Exported, but no module imports it. */
export const separator = "-"
