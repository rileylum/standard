import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Config, Context, Effect, Option } from "effect"
import { currentUser } from "../platform/index.ts"
import { GuardFailed } from "./model.ts"

/**
 * The caller's settings (design 5.4), from the environment the harness passes its hooks. An empty value counts as
 * unset.
 */

const setting = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.filter((value) => value.trim() !== "")))

/** STANDARD_OWNS: the absolute path of a file of Owns globs; unset means a person at the keyboard. */
export const ownsFile = setting("STANDARD_OWNS")

/**
 * The harness whose hook this run answers, from the command line: run provides it. Anything that runs the guard's
 * handlers without run (a test, say) is Claude's.
 */
export const Harness = Context.Reference<"claude" | "codex">("@standard/rules/guard/Harness", {
  defaultValue: () => "claude"
})

/**
 * CLAUDE_PROJECT_DIR, Claude only: the folder Claude Code started the session in, which it sets for every hook. A
 * record made by a later hook takes its root from it, since the agent's working folder may have moved by then. Codex
 * sets none of its own, but a Codex process can inherit one (started under Claude Code, say) that names another
 * folder, so under codex it is never read.
 */
export const projectDir = Effect.gen(function*() {
  if ((yield* Harness) === "codex") {
    return Option.none<string>()
  }
  return yield* setting("CLAUDE_PROJECT_DIR")
})

/**
 * The guard's private folder for session records, the user's own: $XDG_RUNTIME_DIR/standard-guard, else
 * standard-guard-<uid> in $TMPDIR or the system's temporary folder.
 */
export const stateRoot = Effect.gen(function*() {
  const runtime = yield* setting("XDG_RUNTIME_DIR")
  if (Option.isSome(runtime)) {
    return join(resolve(runtime.value), "standard-guard")
  }
  const temp = Option.getOrElse(yield* setting("TMPDIR"), () => tmpdir())
  return join(resolve(temp), `standard-guard-${currentUser() ?? "user"}`)
})

/**
 * The harnesses' own settings folders for the user: Claude Code's ($CLAUDE_CONFIG_DIR, and ~/.claude) and Codex's
 * ($CODEX_HOME, and ~/.codex).
 */
export const harnessFolders = Effect.gen(function*() {
  const home = Option.getOrElse(yield* setting("HOME"), () => homedir())
  const claude = yield* setting("CLAUDE_CONFIG_DIR")
  const codex = yield* setting("CODEX_HOME")
  return {
    claude: [...Option.toArray(claude), join(home, ".claude")].map((dir) => resolve(dir)),
    codex: [...Option.toArray(codex), join(home, ".codex")].map((dir) => resolve(dir))
  }
})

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
