import { Effect, Option } from "effect"
import { Files, Git } from "../platform/index.ts"
import type { Process } from "../platform/index.ts"
import { isEvent as isClaudeEvent, parse as parseClaude, render as renderClaude } from "./claude.ts"
import { isEvent as isCodexEvent, parse as parseCodex, render as renderCodex } from "./codex.ts"
import { Decision, GuardEvent } from "./model.ts"
import type { EditUnreadable, GuardFailed, Output } from "./model.ts"
import { postEdit } from "./post-edit.ts"
import { preEdit } from "./pre-edit.ts"
import { load } from "./session.ts"
import { Harness, projectDir, stuckPath } from "./settings.ts"
import { stop, UNCHECKED_HEADING, UNCHECKED_LINE, UNCHECKED_TITLE } from "./stop.ts"

/**
 * One guard run: `<claude|codex> <event>` with the hook's payload on stdin. Every failure blocks: a guard that can't
 * decide must not let the edit or the stop through (design R1). The exception is a stop that follows a blocked one
 * (the harness's stop_hook_active): a failure while handling it lets it through with a warning to the person, so a
 * stop that can't be checked is blocked at most once, not on every round. That stop is also written to the stuck file,
 * so a driver that reads it sees the unchecked stop, as it would the guard's own give-up; Stop doesn't take that
 * report for the agent giving up (stop.ts). A payload the guard can't read always blocks, since it can't tell whether
 * the stop is continuing. A wrong command line is a usage error, exit 2.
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

/** What the person should do after a stop the guard failed on was let through: written to them, not to the agent. */
const GUARD_FAILED_PERSON_HINT = "If a setting is named above, fix it; otherwise run pnpm install, then pnpm check and pnpm test."
const NOT_A_REPO_PERSON_HINT = "Run git init in the project (it needs no commit) for the guard to work."

/** One report in the stuck file of a stop let through unchecked, as the template's Stop commands write it too. */
const uncheckedLines = (reason: string, hint: string): string => `${reason}\n${UNCHECKED_LINE} ${hint}\n`

/**
 * The root without the session's record: the lazy start's rule (CLAUDE_PROJECT_DIR, Claude only, else the event's
 * cwd, then its git root), where a folder git can't locate is its own root.
 */
const lateRoot = (cwd: string) =>
  Effect.gen(function*() {
    const folder = Option.getOrElse(yield* projectDir, () => cwd)
    return yield* (yield* Git).locate(folder).pipe(
      Effect.map(({ toplevel }) => toplevel),
      Effect.orElseSucceed(() => folder)
    )
  })

/**
 * The stuck file for a stop the guard failed on: STANDARD_STUCK against the root, else <root>/stuck.md. The root is
 * the session record's, the one the guard's own stuck file uses, when the record loads; when it doesn't (it may be
 * what failed), lateRoot's.
 */
const uncheckedPath = (session: string, cwd: string) =>
  load(session, cwd).pipe(
    Effect.map(({ root }) => root),
    Effect.catchCause(() => lateRoot(cwd)),
    Effect.flatMap(stuckPath)
  )

/** Writes the unchecked stop to the stuck file, a new one or added to one that exists; nothing is overwritten. */
const writeUnchecked = Effect.fnUntraced(function*(path: string, reason: string, hint: string) {
  const files = yield* Files
  const block = uncheckedLines(reason, hint)
  if (!(yield* files.exists(path))) {
    yield* files.write(path, `${UNCHECKED_TITLE}\n\n${block}`)
    return
  }
  const before = (yield* files.read(path)).trimEnd()
  yield* files.write(path, `${before}\n\n${UNCHECKED_HEADING}\n\n${block}`)
})

/**
 * Records a stop let through unchecked and says where: "(see <path>)", or that the file couldn't be written. A
 * failed write still lets the stop through, since blocking would bring the loop back.
 */
const recordUnchecked = (
  session: string,
  cwd: string,
  reason: string,
  hint: string
): Effect.Effect<string, never, Files | Git> =>
  uncheckedPath(session, cwd).pipe(
    Effect.option,
    Effect.catchDefect(() => Effect.succeed(Option.none<string>())),
    Effect.flatMap(Option.match({
      onNone: () => Effect.succeed("(the stuck file couldn't be written)"),
      onSome: (path) =>
        writeUnchecked(path, reason, hint).pipe(
          Effect.as(`(see ${path})`),
          Effect.orElseSucceed(() => `(the stuck file ${path} couldn't be written)`),
          Effect.catchDefect(() => Effect.succeed(`(the stuck file ${path} couldn't be written)`))
        )
    }))
  )

/** The warning for a continuing stop the guard failed on: it went through, nothing checked it, and where it's recorded. */
const unchecked = (session: string, cwd: string, why: string, hint: string) => {
  const reason = `guard failed: ${why.trim().replace(/\.$/u, "")}`
  return recordUnchecked(session, cwd, reason, hint).pipe(
    Effect.map((where) => `${reason}. This stop was let through unchecked ${where}. ${hint}`)
  )
}

interface Dispatched {
  readonly harness: typeof Harness.Service
  readonly parsed: Effect.Effect<GuardEvent, GuardFailed | EditUnreadable, Files>
  readonly render: (decision: Decision, canAsk: boolean) => Output
}

/** The harness's parsed event and its renderer, or none for a command line the guard doesn't know. */
const dispatch = (harness: string, event: string, input: string): Option.Option<Dispatched> => {
  if (harness === "claude" && isClaudeEvent(event)) {
    return Option.some({ harness: "claude", parsed: parseClaude(event, input), render: renderClaude })
  }
  if (harness === "codex" && isCodexEvent(event)) {
    return Option.some({ harness: "codex", parsed: parseCodex(event, input), render: renderCodex })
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
  const { harness: chosenHarness, parsed, render } = chosen.value
  const blocked = (reason: string) => Effect.succeed(render(Decision.Block({ reason }), true))
  // A failure while handling a parsed event: a continuing Stop is let through with a warning, anything else blocks.
  const failed = (event: GuardEvent) => (why: string, notARepo = false) =>
    GuardEvent.$is("Stop")(event) && event.continuing
      ? unchecked(event.session, event.cwd, why, notARepo ? NOT_A_REPO_PERSON_HINT : GUARD_FAILED_PERSON_HINT).pipe(
        Effect.map((message) => render(Decision.Warn({ message }), true))
      )
      : blocked(guardFailed(why, notARepo ? NOT_A_REPO_HINT : GUARD_FAILED_HINT))
  return parsed.pipe(
    Effect.flatMap((event) =>
      handle(event).pipe(
        Effect.map((decision) => render(decision, canAskIn(event))),
        Effect.catchTag("GitFailed", (error) => failed(event)(error.message, error.message.includes("not a git repository"))),
        Effect.catch((error) => failed(event)(error.message)),
        // A bug in the guard blocks too, rather than letting the edit through.
        Effect.catchDefect((defect) => failed(event)(String(defect)))
      )
    ),
    // The payload itself failed: there is no event, so no continuing stop to trust.
    Effect.catchTag("EditUnreadable", (error) => blocked(error.message)),
    Effect.catch((error) => blocked(guardFailed(error.message))),
    Effect.catchDefect((defect) => blocked(guardFailed(String(defect)))),
    Effect.provideService(Harness, chosenHarness)
  )
}
