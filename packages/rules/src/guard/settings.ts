import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { Config, Effect, Option } from "effect"
import { GuardFailed } from "./model.ts"

/**
 * The caller's settings (design 5.4), from the environment the harness passes its hooks. An empty value counts as
 * unset.
 */

const setting = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.filter((value) => value.trim() !== "")))

/** STANDARD_OWNS: the absolute path of a file of Owns globs; unset means a person at the keyboard. */
export const ownsFile = setting("STANDARD_OWNS")

/** Where session records live: $TMPDIR, else the system's temporary folder. */
export const tempRoot = setting("TMPDIR").pipe(Config.map(Option.getOrElse(() => tmpdir())))

/** STANDARD_CHECK: the shell command whose exit 0 means done. */
export const checkCommand = setting("STANDARD_CHECK").pipe(Config.map(Option.getOrElse(() => "pnpm check && pnpm test")))

/** STANDARD_STUCK (relative to the root, or absolute), else <root>/stuck.md. */
export const stuckPath = Effect.fnUntraced(function*(root: string) {
  const configured = yield* setting("STANDARD_STUCK")
  return resolve(root, Option.getOrElse(configured, () => "stuck.md"))
})

/** STANDARD_STOP_ROUNDS: how many failing stops in a row are blocked before the guard gives up; 3 by default. */
export const maxRounds = Effect.gen(function*() {
  const configured = yield* setting("STANDARD_STOP_ROUNDS")
  if (Option.isNone(configured)) {
    return 3
  }
  const text = configured.value.trim()
  if (!/^\d+$/u.test(text)) {
    return yield* new GuardFailed({ message: `STANDARD_STOP_ROUNDS is ${JSON.stringify(configured.value)}; set it to a whole number such as 3` })
  }
  return Number(text)
})
