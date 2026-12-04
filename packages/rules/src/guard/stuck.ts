import { Effect, Option } from "effect"
import { Files } from "../platform/index.ts"

/** The stuck file: what a session that gave up leaves for the person, and the text of a failing stop. */

/** The last part of the check's output that a message or the stuck file carries. */
const TAIL = 3000

const tail = (text: string): string => (text.length <= TAIL ? text : text.slice(text.length - TAIL))

/** What one failing stop found: integrity failures, and the check's exit code and output when it failed. */
export interface Failures {
  readonly integrity: ReadonlyArray<string>
  readonly check: Option.Option<{ readonly command: string; readonly code: number; readonly output: string }>
}

/** The failures as text, for a Block message and the stuck file alike. */
export const describe = (failures: Failures): string => {
  const integrity = failures.integrity.length === 0
    ? []
    : ["Protected files changed:", ...failures.integrity.map((line) => `- ${line}`)]
  const check = Option.match(failures.check, {
    onNone: () => [],
    onSome: ({ command, code, output }) => [
      `The check failed: \`${command}\` exited ${code}. The last ${TAIL} characters of its output:`,
      "",
      tail(output).trimEnd()
    ]
  })
  return [...integrity, ...(integrity.length > 0 && check.length > 0 ? [""] : []), ...check].join("\n")
}

/** Writes a new stuck file after the last allowed round, or adds this stop's failures to one already there. */
export const recordStuck = Effect.fnUntraced(function*(path: string, failures: Failures, rounds: number) {
  const files = yield* Files
  if (yield* files.exists(path)) {
    const before = yield* files.read(path)
    yield* files.write(path, `${before.trimEnd()}\n\n## A later failing stop\n\n${describe(failures)}\n`)
    return
  }
  yield* files.write(
    path,
    "# Stuck: the guard gave up\n\n" +
      `Stop was blocked ${rounds} times in a row and the work still fails, so the session ended here.\n\n` +
      `## What failed\n\n${describe(failures)}\n`
  )
})
