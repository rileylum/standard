import { join } from "node:path"
import { Array as Arr, Effect, Option } from "effect"
import { MutantsFailed } from "./model.ts"
import { reset, scratch } from "./scratch.ts"
import { escaped, oneLine } from "./text.ts"
import { atTheCap, CAP, failedOutsideTests, runVitest } from "./vitest.ts"
import type { TestFile, Vitest } from "./vitest.ts"

/**
 * The tests a branch adds: whether fallow named each as a mutant's killer, and how it does over separate runs. New
 * means its id is in a run at HEAD and in none at the merge-base. The ids come from runs, since a test can be made when
 * its file runs.
 */

/** How many times each file holding a new test runs. */
export const RUNS = 10

interface NewTest {
  /** As fallow names a test: the file, "::", and the titles joined with " > ", with fallow's suffix on a repeat. */
  readonly id: string
  readonly file: string
  /** In how many of the RUNS runs it ran: a run that skips it doesn't count. */
  readonly runs: number
  readonly failures: number
  /** How many of the RUNS runs gave no result for its file. */
  readonly incomplete: number
  /**
   * Whether fallow named it as the killer of a mutant. fallow names only the first test that fails, so false doesn't
   * prove that the test can't fail.
   */
  readonly namedAsKiller: boolean
}

/** A test file whose tests are left out: it failed or didn't load, at HEAD or at the merge-base. */
interface UnavailableFile {
  readonly file: string
  readonly at: "head" | "base"
  readonly reason: string
}

export interface NewTests {
  readonly newTests: ReadonlyArray<NewTest>
  /** Why the new tests couldn't be told at all, on one line, when they couldn't: newTests is empty then. */
  readonly newTestsUnavailable?: string
  /** The files left out; at the merge-base, none of the file's tests at HEAD count as new then. */
  readonly newTestsUnavailableFiles: ReadonlyArray<UnavailableFile>
}

interface Search {
  readonly root: string
  /** The merge-base. */
  readonly base: string
  readonly vitest: Vitest
  /** The test files to look in. */
  readonly paths: ReadonlySet<string>
  /** The ids of the tests fallow named as killers, in fallow's form. */
  readonly killers: ReadonlySet<string>
}

/** What one discovery run found: the test files that ran, and those left out with why. */
interface Found {
  readonly files: ReadonlyArray<TestFile>
  readonly left: ReadonlyArray<UnavailableFile>
}

/** Why a file of a discovery run can't be trusted: it didn't load, one of its tests failed, or it failed outside them. */
const whyLeftOut = (file: TestFile): Option.Option<string> => {
  const { message, tests } = file
  if (tests.length === 0 && message !== "") {
    return Option.some(`doesn't load: ${oneLine(message)}`)
  }
  const failed = tests.find(({ status }) => status === "failed")
  return failed === undefined
    ? Option.map(failedOutsideTests(file), (why) => `fails outside its tests: ${why}`)
    : Option.some(`${oneLine(failed.id)} fails`)
}

/**
 * The test files among paths, by running them once, in the clone as its commit has it. vitest takes paths as filters,
 * so it can run other files too. A file that fails or doesn't load is left out and named; a run that leaves no results,
 * or fails with no file to blame (a global setup that throws, say), gives no list, since every test at HEAD would look
 * new.
 */
const testFilesIn = Effect.fnUntraced(function*(vitest: Vitest, paths: ReadonlySet<string>, at: "head" | "base") {
  const where = at === "head" ? "HEAD" : "the merge-base"
  yield* reset(vitest)
  const args = ["run", ...[...paths].sort().map((path) => join(vitest.folder, path)), "--passWithNoTests"]
  const run = yield* runVitest(vitest, args, CAP)
  if (Option.isNone(run.files)) {
    return yield* new MutantsFailed({ message: `the tests didn't run at ${where}: ${run.reason}` })
  }
  const files = run.files.value.filter(({ path }) => paths.has(path))
  const left = files.flatMap((file) => Option.toArray(whyLeftOut(file)).map((reason): UnavailableFile => ({ file: file.path, at, reason })))
  if (!run.passed && left.length === 0) {
    return yield* new MutantsFailed({ message: `vitest failed at ${where}: ${run.reason}` })
  }
  const blamed = new Set(left.map(({ file }) => file))
  const found: Found = { files: files.filter(({ path }) => !blamed.has(path)), left }
  return found
})

const idsOf = ({ tests }: TestFile): ReadonlyArray<string> => [...new Set(tests.map(({ id }) => id))]

/** How the test of this id went in one run of its file. A first attempt that failed is a failure, whatever a retry did. */
const outcomeIn = (id: string) => ({ tests }: TestFile) => {
  const mine = tests.filter((test) => test.id === id)
  const failed = mine.some(({ failedFirst, status }) => status === "failed" || failedFirst)
  return { failed, ran: failed || mine.some(({ status }) => status === "passed") }
}

/** One of a file's RUNS runs that has results for it: the file's results, and how vitest itself ended. */
interface Repeat {
  readonly file: TestFile
  /** Whether vitest exited with 0. */
  readonly passed: boolean
  /** Why vitest failed, when it did. */
  readonly reason: string
}

/** A file's RUNS runs: those with results for it, and how many reached the cap. */
interface Runs {
  readonly results: ReadonlyArray<Repeat>
  readonly capped: number
}

/**
 * Runs a test file RUNS times, and gives its results in each run that has any: none, if it timed out or didn't load.
 * The clone is put back before the first run only: a test that fails once what it leaves has built up is flaky too.
 */
const runAgain = (vitest: Vitest, path: string) =>
  reset(vitest).pipe(
    Effect.andThen(Effect.forEach(Arr.range(1, RUNS), () => runVitest(vitest, ["run", join(vitest.folder, path), "--retry=0"], CAP))),
    Effect.map((runs): Runs => ({
      results: runs.flatMap(({ files, passed, reason }) =>
        Option.getOrElse(files, () => [])
          .filter((file) => file.path === path && file.tests.length > 0)
          .map((file) => ({ file, passed, reason }))
      ),
      capped: runs.filter(({ timedOut }) => timedOut).length
    }))
  )

/**
 * Why vitest failed in a run where the file's own results don't say: an unhandled error or rejection fails the run
 * with every assertion passed. None when vitest passed, or when a test of the file failed.
 */
const failedUnseen = ({ file, passed, reason }: Repeat): Option.Option<string> =>
  passed || file.failed || file.tests.some((test) => test.status === "failed" || test.failedFirst) ? Option.none() : Option.some(reason)

/**
 * Whether fallow's killer id is this test's. With more than one vitest project, fallow puts "<project>::" before it;
 * the rest is the same, its suffix for a repeated name included.
 */
const isKiller = (killers: ReadonlySet<string>, id: string): boolean =>
  [...killers].some((killer) => killer === id || (killer.endsWith(`::${id}`) && !killer.slice(0, -id.length - 2).includes("::")))

/**
 * A file's new tests over its RUNS runs; or, when the file failed outside its tests in some run (an afterAll hook that
 * throws, say), none of them, and the file left out: its tests' own results can't say how it went.
 */
interface Repeated {
  readonly tests: ReadonlyArray<NewTest>
  readonly left: ReadonlyArray<UnavailableFile>
  readonly warnings: ReadonlyArray<string>
}

/** The warning for a file whose runs reached the cap, when any did. */
const cappedWarning = (path: string, capped: number): ReadonlyArray<string> =>
  capped === 0 ? [] : [`${capped} of ${RUNS} runs of ${escaped(path)} gave no result: ${atTheCap(CAP)}`]

/** The new tests and the warnings of the search: those of runs that reached the cap. */
interface Searched {
  readonly tests: NewTests
  readonly warnings: ReadonlyArray<string>
}

const search = Effect.fnUntraced(function*({ base, killers, paths, root, vitest }: Search) {
  const atHead = yield* testFilesIn(vitest, paths, "head")
  const atBase = yield* Effect.scoped(
    scratch(vitest.children, root, base, "base").pipe(
      Effect.flatMap((clone) => testFilesIn({ ...clone, project: vitest.project, children: vitest.children }, paths, "base"))
    )
  )
  const known = new Set(atBase.files.flatMap(idsOf))
  const unknownAtBase = new Set(atBase.left.map(({ file }) => file))
  const added = atHead.files
    .filter(({ path }) => !unknownAtBase.has(path))
    .map((file) => ({ path: file.path, ids: idsOf(file).filter((id) => !known.has(id)) }))
    .filter(({ ids }) => ids.length > 0)
  const tested = yield* Effect.forEach(added, ({ ids, path }) =>
    Effect.map(runAgain(vitest, path), ({ capped, results }): Repeated => {
      const warnings = cappedWarning(path, capped)
      const outside = results.flatMap(({ file }) => Option.toArray(failedOutsideTests(file)))
      if (outside.length > 0) {
        const reason = `fails outside its tests in ${outside.length} of ${RUNS} runs: ${outside[0] ?? ""}`
        return { tests: [], left: [{ file: path, at: "head", reason }], warnings }
      }
      const unseen = results.flatMap((repeat) => Option.toArray(failedUnseen(repeat)))
      if (unseen.length > 0) {
        const reason = `vitest failed with every test of the file passed in ${unseen.length} of ${RUNS} runs: ${oneLine(unseen[0] ?? "")}`
        return { tests: [], left: [{ file: path, at: "head", reason }], warnings }
      }
      return {
        tests: ids.map((id): NewTest => {
          const outcomes = results.map(({ file }) => outcomeIn(id)(file))
          return {
            id,
            file: path,
            runs: outcomes.filter(({ ran }) => ran).length,
            failures: outcomes.filter(({ failed }) => failed).length,
            incomplete: RUNS - results.length,
            namedAsKiller: isKiller(killers, id)
          }
        }),
        left: [],
        warnings
      }
    }))
  const result: Searched = {
    tests: {
      newTests: tested.flatMap(({ tests }) => tests),
      newTestsUnavailableFiles: [...atHead.left, ...atBase.left, ...tested.flatMap(({ left }) => left)]
    },
    warnings: tested.flatMap(({ warnings }) => warnings)
  }
  return result
})

/**
 * Finds the new tests in paths and runs their files RUNS times. fallow is done by now, so whatever stops this part (a
 * merge-base that can't be installed, say) is a reason in the report, not the end of it.
 */
export const newTests = (options: Search) =>
  options.paths.size === 0
    ? Effect.succeed<Searched>({ tests: { newTests: [], newTestsUnavailableFiles: [] }, warnings: [] })
    : search(options).pipe(
      Effect.catchTag(["MutantsFailed", "NotPutBack"], ({ message }) =>
        Effect.succeed<Searched>({ tests: { newTests: [], newTestsUnavailable: message, newTestsUnavailableFiles: [] }, warnings: [] }))
    )
