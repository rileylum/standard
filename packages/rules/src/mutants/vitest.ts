import { join, relative } from "node:path"
import { Array as Arr, Duration, Effect, Option, Order, Schema } from "effect"
import { Files } from "../platform/index.ts"
import type { ProcessResult } from "../platform/index.ts"
import { forTests } from "./env.ts"
import { MutantsFailed } from "./model.ts"
import { folderForTests } from "./scratch.ts"
import type { Children } from "./scope.ts"
import type { Scratch } from "./scratch.ts"
import { oneLine } from "./text.ts"

/** Runs vitest in a scratch clone and reads what its JSON reporter writes. */

/**
 * Where vitest runs: a scratch clone, with its own vitest, the vitest project to run (--vitest-project), and the
 * commands of this run of mutants.
 */
export interface Vitest extends Scratch {
  readonly project: Option.Option<string>
  readonly children: Children
}

/**
 * A test in a run's results: its id, as fallow names a test (the file, "::", and the titles down to it joined with
 * " > ", and " (2)", " (3)"… after a title that is the second, third… of that name in one run of its file), and how it went, in vitest's words. "pending"
 * is a test without a result, because the run stopped before vitest had it. A test whose own retry option beats the
 * command line's has "passed" after a failed attempt; vitest keeps that attempt's error, so failedFirst says so.
 */
interface TestResult {
  readonly id: string
  readonly status: string
  readonly failedFirst: boolean
}

/**
 * A test file in a run's results. message says why vitest couldn't load it or why it failed, and is empty when it
 * didn't. failed is vitest's word for the file: it can fail with every test passed, in an afterAll hook, say.
 */
export interface TestFile {
  readonly path: string
  readonly message: string
  readonly failed: boolean
  readonly tests: ReadonlyArray<TestResult>
}

/** Why the file failed when none of its tests did, as a hook outside them can make it: none when it didn't. */
export const failedOutsideTests = ({ failed, message, tests }: TestFile): Option.Option<string> =>
  failed && !tests.some((test) => test.status === "failed" || test.failedFirst)
    ? Option.some(message === "" ? "vitest says it failed, and none of its tests did" : oneLine(message))
    : Option.none()

interface VitestRun {
  /** The files it ran, or none when it left no results to read: it was stopped, crashed, or never started. */
  readonly files: Option.Option<ReadonlyArray<TestFile>>
  readonly timedOut: boolean
  /** Whether it left results and exited with 0. */
  readonly passed: boolean
  /** Why there are no results, or why it failed if no test did: what to say when the run is an error. One line. */
  readonly reason: string
  readonly durationMs: number
}

/** The longest a run of vitest may take. */
export const CAP = Duration.minutes(10)

const Results = Schema.Struct({
  testResults: Schema.Array(Schema.Struct({
    name: Schema.String,
    message: Schema.String,
    status: Schema.optionalKey(Schema.String),
    assertionResults: Schema.Array(Schema.Struct({
      ancestorTitles: Schema.Array(Schema.String),
      title: Schema.String,
      status: Schema.String,
      failureMessages: Schema.optionalKey(Schema.Array(Schema.String))
    }))
  }))
})
const decodeResults = Schema.decodeUnknownEffect(Schema.fromJsonString(Results))

const byPath = Order.mapInput(Order.String, ({ path }: TestFile) => path)

type Assertion = (typeof Results.Type)["testResults"][number]["assertionResults"][number]

/** The tests of one run of one file, each with its id; a repeated name gets fallow's occurrence suffix. */
const testsOf = (path: string, assertions: ReadonlyArray<Assertion>): ReadonlyArray<TestResult> => {
  const seen = new Map<string, number>()
  return assertions.map(({ ancestorTitles, failureMessages = [], status, title }) => {
    const name = [...ancestorTitles, title].join(" > ")
    const occurrence = (seen.get(name) ?? 0) + 1
    seen.set(name, occurrence)
    return {
      id: `${path}::${name}${occurrence === 1 ? "" : ` (${occurrence})`}`,
      status,
      failedFirst: status === "passed" && failureMessages.length > 0
    }
  })
}

/**
 * The results, by file, with paths relative to the clone: the same as to the git root. A file that more than one
 * vitest project runs has results from each, which are put together.
 */
const readResults = Effect.fnUntraced(function*(folder: string, output: string) {
  const { testResults } = yield* decodeResults(yield* (yield* Files).read(output))
  const files = Object.entries(Arr.groupBy(testResults, ({ name }) => relative(folder, name))).map(([path, results]): TestFile => ({
    path,
    message: results.find(({ message }) => message !== "")?.message ?? "",
    failed: results.some(({ status }) => status === "failed"),
    tests: results.flatMap(({ assertionResults }) => testsOf(path, assertionResults))
  }))
  return Arr.sort(files, byPath)
})

/** Lines of stderr that say nothing of a failure: blank ones, vitest's "⎯⎯⎯ Startup Error ⎯⎯⎯", and Node's warnings. */
const SAYS_NOTHING = /^(?:$|⎯|\(node:\d+\) |\(Use `node --trace-)/u
/** "Error: …", "TypeError [ERR_X]: …", "FATAL ERROR: …". Node prints where it stopped before it names the error. */
const NAMES_ERROR = /error(?: \[\w+\])?: /iu

/** Why the run failed: the first line of stderr that says so, or the first file that didn't load, or only the exit code. */
const reasonOf = ({ code, stderr }: ProcessResult, files: Option.Option<ReadonlyArray<TestFile>>): string => {
  const lines = stderr.split("\n").map((line) => oneLine(line)).filter((line) => !SAYS_NOTHING.test(line))
  const said = lines.find((line) => NAMES_ERROR.test(line)) ?? lines[0]
  if (said !== undefined) {
    return said
  }
  return Option.match(files, {
    onNone: () => `vitest exited with ${code} and left no results`,
    onSome: (ran) => oneLine(ran.find(({ message }) => message !== "")?.message ?? `vitest exited with ${code}, and not for a failed test of the file`)
  })
}

const seconds = (cap: Duration.Duration): string => `${Math.round(Duration.toSeconds(cap))} s`

/**
 * Why a run that reached the cap has no results. A process that a test starts and leaves holding its worker's output
 * keeps vitest running, so such a run ends only here.
 */
export const atTheCap = (cap: Duration.Duration): string =>
  `vitest was still running at mutants' cap of ${seconds(cap)} on one run, and was stopped; a process a test starts that ` +
  "holds a test worker's output open keeps vitest running until then"

/**
 * Runs vitest with the given arguments, for at most cap: then it and everything it started are stopped. Each run has a
 * temporary folder of its own: for its results, so a run that leaves none can't be given an older run's, and for its
 * tests, which don't always remove what they put there. Bail and coverage are always given, so the project's own
 * settings don't count: its coverage thresholds, for one, would fail a run of only some of its tests.
 */
export const runVitest = Effect.fnUntraced(function*(
  { children, folder, project }: Vitest,
  args: ReadonlyArray<string>,
  cap: Duration.Duration
) {
  const temporary = yield* folderForTests
  const output = join(temporary, "mutants-results.json")
  const [cmd, command] = forTests(temporary, "node", [
    join(folder, "node_modules/vitest/vitest.mjs"),
    ...args,
    ...Option.match(project, { onNone: () => [], onSome: (name) => [`--project=${name}`] }),
    "--bail=0",
    "--coverage.enabled=false",
    "--reporter=json",
    `--outputFile.json=${output}`
  ])
  const [took, ended] = yield* children.run(cmd, command, folder).pipe(
    Effect.catchTag("ProcessFailed", ({ message }) => Effect.succeed<ProcessResult>({ stdout: "", stderr: message, code: 1 })),
    Effect.timeoutOption(cap),
    Effect.timed
  )
  const files = Option.isNone(ended) ? Option.none() : yield* Effect.option(readResults(folder, output))
  const run: VitestRun = {
    files,
    timedOut: Option.isNone(ended),
    passed: Option.isSome(files) && Option.exists(ended, ({ code }) => code === 0),
    reason: Option.match(ended, { onNone: () => atTheCap(cap), onSome: (result) => reasonOf(result, files) }),
    durationMs: Math.round(Duration.toMillis(took))
  }
  return run
}, Effect.scoped, Effect.catchTag("FileError", (error) => Effect.fail(new MutantsFailed({ message: `scratch folder failed: ${error.message}` }))))
