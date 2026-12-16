import { STATUSES } from "./fallow.ts"
import type { MutantResult, SkippedFile, Status } from "./fallow.ts"
import { RUNS } from "./newtests.ts"
import type { NewTests } from "./newtests.ts"
import { escaped, oneLine } from "./text.ts"

/** What a run of mutants found, and how it is printed. */

/** The report, which is also its JSON. Paths are relative to the git root. */
export interface Report extends NewTests {
  readonly schemaVersion: 1
  /** The merge-base of HEAD and --base. */
  readonly base: string
  readonly head: string
  /** What made and ran the mutants. version is null when fallow didn't run: there was nothing for it, or it failed. */
  readonly engine: { readonly name: "fallow"; readonly version: string | null }
  /**
   * mutants: every mutant fallow listed, pending ones included; run: those it ran (neither pending, noCoverage nor
   * pruned); notRun: the pending ones that fallow's time limits stopped (its per-mutant cap or the run's time budget);
   * leftOut: the pending ones left out of the run (past --max, or past the committed per-line limit); max: --max (0: no
   * limit). Each mutant is in one place: mutants is the length of the mutants list, plus notRun, plus leftOut.
   */
  readonly sampled: {
    readonly mutants: number
    readonly run: number
    readonly notRun: number
    readonly leftOut: number
    readonly max: number
  }
  /** How many of the listed mutants have each status; pending ones aren't listed. */
  readonly summary: Readonly<Record<Status, number>>
  readonly mutants: ReadonlyArray<MutantResult>
  readonly notRun: { readonly uncommitted: ReadonlyArray<string>; readonly skipped: ReadonlyArray<SkippedFile> }
  readonly warnings: ReadonlyArray<string>
}

/**
 * What the human report says beside the JSON's fields: the vitest project, whether fallow's score gate failed, and
 * whether fallow failed to run.
 */
export interface Said {
  /** The one vitest project that ran, when --vitest-project named one; every project ran otherwise. */
  readonly project?: string
  /** Whether fallow couldn't run: told apart from a branch that gave it nothing to run. */
  readonly fallowFailed?: boolean
  readonly scoreGateFailed?: boolean
  /** Whether the branch changed any source line: told apart from changed lines that gave no mutant. */
  readonly changedSource: boolean
}

/** How many of the mutants have each status. */
export const summaryOf = (mutants: ReadonlyArray<MutantResult>): Report["summary"] => {
  const count = (status: Status) => mutants.filter((mutant) => mutant.status === status).length
  return {
    killed: count("killed"),
    survived: count("survived"),
    timeout: count("timeout"),
    error: count("error"),
    noCoverage: count("noCoverage"),
    pruned: count("pruned")
  }
}

const SHORT_SHA = 7
const LONGEST_CODE = 60
const MOST_LISTED = 10

/** How a status reads for people. */
const WORDS: Readonly<Record<Status, string>> = {
  killed: "killed",
  survived: "survived",
  timeout: "timeout",
  error: "error",
  noCoverage: "no coverage",
  pruned: "pruned"
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

/** The paths on one line, at most MOST_LISTED of them. */
const listed = (paths: ReadonlyArray<string>): string => {
  const more = paths.length - MOST_LISTED
  return `${paths.slice(0, MOST_LISTED).map(escaped).join(", ")}${more > 0 ? ` and ${more} more` : ""}`
}

/** What ran the mutants, and the vitest projects that fallow's runs and mutants' own (related, new tests) used. */
const ranBy = ({ engine }: Report, { fallowFailed = false, project }: Said): string => {
  if (engine.version === null) {
    return fallowFailed ? "fallow didn't run" : "nothing for fallow to run"
  }
  return `fallow ${engine.version}, ${project === undefined ? "every vitest project" : `project ${escaped(project)}`}`
}

const heading = (report: Report, said: Said): string => {
  const { base, head, sampled } = report
  return `mutants, ${base.slice(0, SHORT_SHA)} → ${head.slice(0, SHORT_SHA)}: ${sampled.run} of ${sampled.mutants} run (${ranBy(report, said)})`
}

/** The pending mutants, when any: those left out by a limit, and those fallow's time limits stopped. */
const pendingLines = ({ sampled: { leftOut, max, notRun } }: Report): ReadonlyArray<string> => {
  const limits = max === 0 ? "the committed per-line limit" : `--max ${max}, or the committed per-line limit`
  const parts = [
    ...(leftOut === 0 ? [] : [`${leftOut} left out (${limits})`]),
    ...(notRun === 0 ? [] : [`${notRun} stopped by fallow's time cap`])
  ]
  return parts.length === 0 ? [] : [`  not run: ${parts.join(" · ")}`]
}

const mutantLine = ({ column, edit, file, line, operator, status, statusReason }: MutantResult): string => {
  const reason = statusReason === null ? "" : `  (${oneLine(statusReason)})`
  return `${WORDS[status].padEnd(9)} ${escaped(file)}:${line}:${column}  ${escaped(operator)}  ${oneLine(edit, LONGEST_CODE)}${reason}`
}

/** The mutants that ran and weren't killed: survivors first, then timeouts and errors. */
const ranLines = ({ mutants }: Report): ReadonlyArray<string> =>
  (["survived", "timeout", "error"] as const).flatMap((status) => mutants.filter((mutant) => mutant.status === status).map(mutantLine))

/** Files whose changed lines no test runs, a line each with how many mutants. */
const noCoverageLines = ({ mutants }: Report, { project }: Said): ReadonlyArray<string> => {
  const uncovered = mutants.filter(({ status }) => status === "noCoverage")
  const tests = project === undefined ? "no test" : `no test in project ${escaped(project)}`
  return [...new Set(uncovered.map(({ file }) => file))].map((file) =>
    `no coverage  ${escaped(file)}  ${tests} runs these lines  (${plural(uncovered.filter((mutant) => mutant.file === file).length, "mutant")})`)
}

/**
 * The new tests that need a look: those that failed or didn't run every time, then those fallow never named as a
 * killer. When not every mutant ran, a good test can go unnamed, so the line says the sample and lists no names; with
 * no mutants at all, it says there were none to kill. The JSON has every one.
 */
const newTestLines = ({ newTests, newTestsUnavailable, newTestsUnavailableFiles, sampled }: Report, all: boolean): ReadonlyArray<string> => {
  if (newTestsUnavailable !== undefined) {
    return [`new tests: not measured (${oneLine(newTestsUnavailable)})`]
  }
  const idle = newTests.filter(({ namedAsKiller }) => !namedAsKiller)
  const flaky = newTests.filter(({ failures }) => failures > 0)
  const partial = newTests.filter(({ runs }) => runs < RUNS)
  const more = idle.length - MOST_LISTED
  // With no mutants there was nothing to kill, so no test is listed as never named (review v4-3 d).
  const none = sampled.mutants === 0
  const listing = all && !none
  const sample = all ? "" : ` (sample: ${sampled.run} of ${sampled.mutants})`
  const killers = none ? "no mutants to kill" : `never named as a killer ${idle.length}${sample}`
  return [
    `new tests: ${newTests.length} · ${killers} · failed in some of ${RUNS} runs ${flaky.length}`,
    ...flaky.map(({ failures, id }) => `  failed in ${failures} of ${RUNS} runs  ${escaped(id)}`),
    ...partial.map(({ id, incomplete, runs }) => `  ran in ${runs} of ${RUNS} runs, ${incomplete} gave no result  ${escaped(id)}`),
    ...(listing ? idle.slice(0, MOST_LISTED).map(({ id }) => `  never named as a killer  ${escaped(id)}`) : []),
    ...(listing && more > 0 ? [`  and ${more} more never named as a killer (--format json lists them)`] : []),
    ...newTestsUnavailableFiles.map(({ at, file, reason }) => `  left out, ${at === "head" ? "at HEAD" : "at the merge-base"}: ${escaped(file)} ${oneLine(reason)}`)
  ]
}

const notRunLines = ({ notRun: { skipped, uncommitted } }: Report): ReadonlyArray<string> => [
  ...skipped.map(({ file, reason }) => `not mutated, fallow skipped it: ${escaped(file)} (${oneLine(reason)})`),
  ...(uncommitted.length === 0 ? [] : [`uncommitted changes, not mutated: ${listed(uncommitted)}`])
]

const SURVIVED_MEANS = "survived: every test that runs the mutant's line passed with the mutant in it."

/** Why there are no mutants, when there are none. */
const noneLines = ({ base, head, mutants, sampled }: Report, { changedSource, fallowFailed = false }: Said): ReadonlyArray<string> => {
  if (base === head) {
    return [`no commits since ${base.slice(0, SHORT_SHA)}: HEAD is the merge-base`]
  }
  if (!changedSource) {
    return ["no changed source lines to mutate"]
  }
  // When fallow didn't run, nothing was tried: its note says why.
  return !fallowFailed && mutants.length === 0 && sampled.mutants === 0 ? ["the changed source lines gave no mutants"] : []
}

const human = (report: Report, said: Said): string => {
  const { summary } = report
  return [
    heading(report, said),
    `  ${STATUSES.map((status) => `${WORDS[status]} ${summary[status]}`).join(" · ")}`,
    ...pendingLines(report),
    ...noneLines(report, said),
    ...(said.scoreGateFailed === true ? ["fallow's score gate failed (a minimum score in the committed fallow config); mutants only reports it"] : []),
    ...ranLines(report),
    ...noCoverageLines(report, said),
    ...newTestLines(report, report.sampled.run + summary.noCoverage + summary.pruned === report.sampled.mutants),
    ...notRunLines(report),
    ...report.warnings.map((warning) => `note: ${oneLine(warning)}`),
    ...(summary.survived === 0 ? [] : [SURVIVED_MEANS])
  ].join("\n")
}

/** The report as --format says, with a final newline. */
export const render = (report: Report, format: "human" | "json", said: Said = { changedSource: true }): string =>
  `${format === "json" ? JSON.stringify(report, null, 2) : human(report, said)}\n`
