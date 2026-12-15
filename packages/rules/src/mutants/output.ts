import { Effect } from "effect"

/**
 * Waits until what mutants wrote to stdout and stderr has been handed to the system. The runtime ends the process at
 * once on a non-zero exit, and on a pipe Node writes in the background: without this, a reader of the JSON report could
 * get it cut short exactly when the exit is 2, and the reason on stderr could be lost.
 */
export const flushed = Effect.callback<void>((resume) => {
  let left = 2
  const done = () => {
    left -= 1
    if (left === 0) {
      resume(Effect.void)
    }
  }
  process.stdout.write("", done)
  process.stderr.write("", done)
})
