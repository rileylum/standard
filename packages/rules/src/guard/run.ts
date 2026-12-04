import { Effect, Option } from "effect"
import type { Files, Git, Process } from "../platform/index.ts"
import { isEvent as isClaudeEvent, parse as parseClaude, render as renderClaude } from "./claude.ts"
import { isEvent as isCodexEvent, parse as parseCodex, render as renderCodex } from "./codex.ts"
import { Decision, GuardEvent } from "./model.ts"
import type { GuardFailed, Output, PatchUnreadable } from "./model.ts"
import { postEdit } from "./post-edit.ts"
import { preEdit } from "./pre-edit.ts"
import { load } from "./session.ts"
import { stop } from "./stop.ts"

/**
 * One guard run: `<claude|codex> <event>` with the hook's payload on stdin. Every failure blocks: a guard that can't
 * decide must not let the edit or the stop through (design R1). A wrong command line is a usage error, exit 2.
 */

const USAGE = "usage: node dist/guard/main.js <claude|codex> <session-start|pre-edit|post-edit|stop> " +
  "(codex has no post-edit), with the hook's JSON payload on stdin"

/** What to do when the guard itself fails: nothing about the change can fix it, so the person has to. */
export const GUARD_FAILED_HINT = "The guard blocks whatever it can't check, so this isn't about the change itself. " +
  "If a setting is named above, fix it; otherwise run pnpm install and try again, and if it still fails, " +
  "tell the person this message."

/** The guard works in a git repository only: its root, and what Stop compares, come from git. */
const NOT_A_REPO_HINT = "The guard works only inside a git repository, and this folder isn't in one: run git init " +
  "in the project (it needs no commit), then try again."

const guardFailed = (why: string, hint = GUARD_FAILED_HINT): string => `guard failed: ${why}\n${hint}`

interface Dispatched {
  readonly parsed: Effect.Effect<GuardEvent, GuardFailed | PatchUnreadable, Files>
  readonly render: (decision: Decision, canAsk: boolean) => Output
}

/** The harness's parsed event and its renderer, or none for a command line the guard doesn't know. */
const dispatch = (harness: string, event: string, input: string): Option.Option<Dispatched> => {
  if (harness === "claude" && isClaudeEvent(event)) {
    return Option.some({ parsed: parseClaude(event, input), render: renderClaude })
  }
  if (harness === "codex" && isCodexEvent(event)) {
    return Option.some({ parsed: parseCodex(event, input), render: renderCodex })
  }
  return Option.none()
}

const handle = (event: GuardEvent) =>
  GuardEvent.$match(event, {
    SessionStart: ({ session, cwd }) => load(session, cwd, true).pipe(Effect.as(Decision.Allow())),
    PreEdit: ({ canAsk, cwd, edits, session }) => preEdit(session, cwd, edits, canAsk),
    PostEdit: ({ session, cwd, paths }) => postEdit(session, cwd, paths),
    Stop: ({ session, cwd, continuing }) => stop(session, cwd, continuing)
  })

/** Whether the harness can ask the person about this event's edits. */
const canAskIn = (event: GuardEvent): boolean => !GuardEvent.$is("PreEdit")(event) || event.canAsk

export const run = (argv: ReadonlyArray<string>, input: string): Effect.Effect<Output, never, Files | Git | Process> => {
  const [harness = "", event = ""] = argv
  const chosen = dispatch(harness, event, input)
  if (Option.isNone(chosen) || argv.length !== 2) {
    return Effect.succeed({ stdout: "", stderr: `${USAGE}\n`, code: 2 })
  }
  const { parsed, render } = chosen.value
  const blocked = (reason: string) => Effect.succeed(render(Decision.Block({ reason }), true))
  return parsed.pipe(
    Effect.flatMap((event) => handle(event).pipe(Effect.map((decision) => render(decision, canAskIn(event))))),
    Effect.catchTag("PatchUnreadable", (error) => blocked(error.message)),
    Effect.catchTag("GitFailed", (error) =>
      blocked(guardFailed(error.message, error.message.includes("not a git repository") ? NOT_A_REPO_HINT : GUARD_FAILED_HINT))),
    Effect.catch((error) => blocked(guardFailed(error.message))),
    // A bug in the guard blocks too, rather than letting the edit through.
    Effect.catchDefect((defect) => blocked(guardFailed(String(defect))))
  )
}
