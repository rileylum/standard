import { Effect, Option } from "effect"
import { Files } from "../platform/index.ts"

/** The stuck file: what a session that gave up leaves for the person, and the text of a failing stop. */

/** The last part of the check's output that a message or the stuck file carries. */
const TAIL = 3000

const tail = (text: string): string => (text.length <= TAIL ? text : text.slice(text.length - TAIL))

/**
 * What one failing stop found: integrity failures, why integrity couldn't be checked at all (a git or file error
 * while comparing the project with the start), and the check's exit code and output when it failed (code null: it
 * couldn't start). lazy: the guard's record began at a later hook than SessionStart.
 */
export interface Failures {
  readonly integrity: ReadonlyArray<string>
  readonly unchecked: Option.Option<string>
  readonly check: Option.Option<{ readonly command: string; readonly code: number | null; readonly output: string }>
  readonly lazy: boolean
}

/** Said when the first hook to run made the record (design 5.3, the lazy start). */
const LAZY_NOTE = "Integrity wasn't recorded this session: the guard's record began at its first hook, not at the " +
  "session's start, so a change made before then isn't checked."

/**
 * Told to the agent under the integrity failures: the guard can't tell a person's change from the agent's, and a
 * person's isn't the agent's to undo.
 */
const PERSON_MADE_IT = "If the person made this change, leave it and tell them; protected changes belong " +
  "between sessions or through the prompt."

const checkLines = (failures: Failures): ReadonlyArray<string> =>
  Option.match(failures.check, {
    // The check runs only once integrity holds, so a changed script can't run before the Block.
    onNone: () => {
      if (failures.integrity.length > 0) {
        return ["The check runs once the protected files are back as they were."]
      }
      return Option.isSome(failures.unchecked) ? ["The check runs once integrity can be checked."] : []
    },
    onSome: ({ code, command, output }) => [
      code === null
        ? `The check couldn't start: \`${command}\`: ${output}`
        : `The check failed: \`${command}\` exited ${code}. The last ${TAIL} characters of its output:`,
      ...(code === null ? [] : ["", tail(output).trimEnd()])
    ]
  })

const uncheckedLines = (failures: Failures): ReadonlyArray<string> =>
  Option.match(failures.unchecked, {
    onNone: () => [],
    onSome: (why) => [
      `Integrity couldn't be checked: the guard couldn't compare the project with the session's start (${why}). ` +
      "Fix what that names (a lock file a crashed git command left, say), then stop again."
    ]
  })

/** The failures as text, for the stuck file, and with toAgent for a Block message, which adds what the agent does. */
export const describe = (failures: Failures, toAgent = false): string => {
  const integrity = failures.integrity.length === 0
    ? []
    : ["Protected files changed:", ...failures.integrity.map((line) => `- ${line}`), ...(toAgent ? [PERSON_MADE_IT] : [])]
  const sections = [failures.lazy ? [LAZY_NOTE] : [], uncheckedLines(failures), integrity, checkLines(failures)]
  return sections.flatMap((lines) => (lines.length > 0 ? [lines.join("\n")] : [])).join("\n\n")
}

const gaveUp = (failures: Failures, rounds: number): string =>
  "# Stuck: the guard gave up\n\n" +
  `Stop was blocked ${rounds} times in a row and the work still fails, so the session ended here.\n\n` +
  `## What failed\n\n${describe(failures)}\n`

/**
 * Records a failing stop in the stuck file: a new file after the last allowed round, this stop's failures added to
 * one this session wrote (ours), and the whole account added after one left from before the session.
 */
export const recordStuck = Effect.fnUntraced(function*(path: string, failures: Failures, rounds: number, ours: boolean) {
  const files = yield* Files
  if (!(yield* files.exists(path))) {
    yield* files.write(path, gaveUp(failures, rounds))
    return
  }
  const before = (yield* files.read(path)).trimEnd()
  yield* files.write(
    path,
    ours ? `${before}\n\n## A later failing stop\n\n${describe(failures)}\n` : `${before}\n\n${gaveUp(failures, rounds)}`
  )
})
