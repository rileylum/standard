import { join } from "node:path"
import { Effect, Option } from "effect"
import { CAP, runVitest } from "./vitest.ts"
import type { Vitest } from "./vitest.ts"

/**
 * The test files that reach the changed source files, by the imports vitest follows: one `vitest related … --run` on
 * the code as HEAD has it. They are where the new tests are looked for, beside the changed test files; what fallow
 * mutates, and which tests it runs, is fallow's own.
 */

interface Related {
  /** The test files the run ran, relative to the git root. */
  readonly tests: ReadonlyArray<string>
  /** Why the run gave no list, when it gave none: a warning, since only the changed test files are looked in then. */
  readonly warning: Option.Option<string>
}

export const related = Effect.fnUntraced(function*(vitest: Vitest, sources: ReadonlyArray<string>) {
  if (sources.length === 0) {
    return { tests: [], warning: Option.none() } satisfies Related
  }
  const run = yield* runVitest(vitest, ["related", ...sources.map((path) => join(vitest.folder, path)), "--run", "--passWithNoTests"], CAP)
  const found: Related = Option.match(run.files, {
    onNone: () => ({
      tests: [],
      warning: Option.some(`the related run left no results (${run.reason}): new tests are looked for in the changed test files only`)
    }),
    onSome: (files) => ({
      tests: files.map(({ path }) => path),
      warning: run.passed || files.some(({ failed }) => failed)
        ? Option.none()
        : Option.some(`the related run failed outside any test file (${run.reason}): new tests that only it would find are missing`)
    })
  })
  return found
})
