import { Effect, Option } from "effect"
import { Git } from "../platform/index.ts"
import { changed, isSource, isTestCode } from "./diff.ts"
import { runFallow } from "./fallow.ts"
import type { Mutated } from "./fallow.ts"
import { MutantsFailed } from "./model.ts"
import { newTests } from "./newtests.ts"
import type { NewTests } from "./newtests.ts"
import { related } from "./related.ts"
import { summaryOf } from "./report.ts"
import type { Report, Said } from "./report.ts"
import { gitState, gitStateChanges, reset, scratch } from "./scratch.ts"
import { children } from "./scope.ts"
import type { Children } from "./scope.ts"
import type { Vitest } from "./vitest.ts"

/** What the command line asks for. */
interface Options {
  /** The branch, tag or commit whose merge-base with HEAD the changes count from. */
  readonly base: string
  /** The most covered mutants fallow runs; 0 is no limit. */
  readonly max: number
  /** The vitest project whose tests run, when vitest has more than one. */
  readonly project: Option.Option<string>
}

/** The report, what the human form says beside it, and why the exit is 2 when fallow couldn't start. */
export interface Outcome {
  readonly report: Report
  readonly said: Said
  readonly failed: Option.Option<string>
}

/** The commits a run compares, and the git toplevel they're in. */
interface Commits {
  readonly root: string
  readonly base: string
  readonly head: string
}

/**
 * The changed files: source files, and files that can be tests. Every changed source file counts for the related run,
 * even one whose change only deletes lines, since a deletion can add tests (a filter in front of a test.each list).
 */
interface Changed {
  readonly sources: ReadonlyArray<string>
  readonly testCode: ReadonlyArray<string>
  /** The patch fallow mutates: every changed file's but the test support's. */
  readonly patch: string
}

/** What ran in the scratch clone. fallow is none when it couldn't start, with the reason. */
interface InScratch {
  readonly fallow: Option.Option<Mutated>
  readonly failed: Option.Option<string>
  readonly tests: NewTests
  readonly warnings: ReadonlyArray<string>
}

const gitFailed = ({ message }: { readonly message: string }) => new MutantsFailed({ message: `git failed: ${message}` })

const NO_TESTS: NewTests = { newTests: [], newTestsUnavailableFiles: [] }

/** fallow, and what it found, as warnings and killers; or why it couldn't start. */
const fallowIn = (vitest: Vitest, mergeBase: string, max: number, patch: string) =>
  runFallow(vitest, { mergeBase, max, patch }).pipe(
    Effect.map((mutated) => ({ fallow: Option.some(mutated), failed: Option.none<string>() })),
    Effect.catchTag("FallowNotStarted", ({ message }) => Effect.succeed({ fallow: Option.none<Mutated>(), failed: Option.some(message) }))
  )

/**
 * In a scratch clone of HEAD: the related run, fallow, then the new tests among testCode and the tests the related run
 * found. The clone's git state is read after the install, before any test runs, and again after the last.
 */
const inScratch = Effect.fnUntraced(function*(
  commits: Commits,
  options: Options,
  kids: Children,
  { patch, sources, testCode }: Changed
) {
  const { base, head, root } = commits
  const vitest: Vitest = { ...yield* scratch(kids, root, head, "head"), project: options.project, children: kids }
  const before = yield* gitState(vitest)
  const reached = yield* related(vitest, sources)
  yield* reset(vitest).pipe(Effect.mapError(({ message }) => new MutantsFailed({ message })))
  const { failed, fallow } = yield* fallowIn(vitest, base, options.max, patch)
  const killers = new Set(Option.match(fallow, { onNone: () => [], onSome: (found) => found.killers }))
  const searched = Option.isSome(failed)
    ? { tests: { ...NO_TESTS, newTestsUnavailable: "fallow didn't run" }, warnings: [] }
    : yield* newTests({ ...commits, vitest, paths: new Set([...testCode, ...reached.tests]), killers })
  const changes = gitStateChanges(before, yield* gitState(vitest))
  const outcome: InScratch = {
    fallow,
    failed,
    tests: searched.tests,
    warnings: [
      ...Option.toArray(reached.warning),
      ...Option.match(fallow, { onNone: () => [], onSome: ({ warnings }) => warnings }),
      ...searched.warnings,
      ...changes
    ]
  }
  return outcome
}, Effect.scoped)

const NOTHING: InScratch = { fallow: Option.none(), failed: Option.none(), tests: NO_TESTS, warnings: [] }

/** The git toplevel that holds the working directory, and HEAD's commit. */
const locate = Effect.gen(function*() {
  const git = yield* Git
  const { toplevel: root } = yield* git.locate(".")
  const head = yield* git.head(root)
  return Option.isSome(head) ? { root, head: head.value } : yield* new MutantsFailed({ message: "HEAD has no commit yet" })
})

/**
 * The report on the repository that holds the working directory: what its tests notice of what changed between HEAD and
 * its merge-base with options.base.
 */
export const run = Effect.fnUntraced(function*(options: Options) {
  const { head, root } = yield* locate
  const { base, files, patch, uncommitted } = yield* changed(root, options.base, head)
  const commits: Commits = { root, base, head }
  const sources = files.filter(({ path }) => isSource(path))
  const testCode = files.map(({ path }) => path).filter(isTestCode)
  const kids = yield* children
  const { failed, fallow, tests, warnings } = base === head || sources.length + testCode.length === 0
    ? NOTHING
    : yield* inScratch(commits, options, kids, { sources: sources.map(({ path }) => path), testCode, patch })
  const mutants = Option.match(fallow, { onNone: () => [], onSome: (found) => found.mutants })
  const report: Report = {
    schemaVersion: 1,
    base,
    head,
    engine: { name: "fallow", version: Option.match(fallow, { onNone: () => null, onSome: ({ version }) => version }) },
    sampled: {
      mutants: Option.match(fallow, { onNone: () => 0, onSome: ({ listed }) => listed }),
      run: Option.match(fallow, { onNone: () => 0, onSome: (found) => found.run }),
      notRun: Option.match(fallow, { onNone: () => 0, onSome: (found) => found.notRun }),
      leftOut: Option.match(fallow, { onNone: () => 0, onSome: (found) => found.leftOut }),
      max: options.max
    },
    summary: summaryOf(mutants),
    mutants,
    ...tests,
    notRun: { uncommitted, skipped: Option.match(fallow, { onNone: () => [], onSome: ({ skipped }) => skipped }) },
    warnings: [...Option.toArray(failed).map((why) => `fallow didn't run: ${why}`), ...warnings, ...yield* kids.warnings]
  }
  const said: Said = {
    ...Option.match(options.project, { onNone: () => ({}), onSome: (project) => ({ project }) }),
    scoreGateFailed: Option.exists(fallow, ({ scoreGateFailed }) => scoreGateFailed),
    fallowFailed: Option.isSome(failed),
    changedSource: sources.some(({ ranges }) => ranges.length > 0)
  }
  const outcome: Outcome = { report, said, failed }
  return outcome
}, Effect.catchTag("GitFailed", (error) => Effect.fail(gitFailed(error))))
