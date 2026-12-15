import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"
import { Effect, Option, Schema } from "effect"
import { Files } from "../platform/index.ts"
import type { ProcessResult } from "../platform/index.ts"
import { forTests } from "./env.ts"
import { isTestSupport } from "./diff.ts"
import { MutantsFailed } from "./model.ts"
import { folderForTests } from "./scratch.ts"
import type { Vitest } from "./vitest.ts"
import { oneLine } from "./text.ts"

/**
 * fallow mutation, run once in the scratch clone: it makes the mutants of the changed lines, runs the tests that cover
 * each, and reports what became of it. This file finds the clone's own fallow, runs it, and maps its report to ours.
 */

/** Our statuses. noCoverage and pruned ran no test: fallow's reach, kept apart from survived. */
export const STATUSES = ["killed", "survived", "timeout", "error", "noCoverage", "pruned"] as const

export type Status = (typeof STATUSES)[number]

/** A mutant fallow made, and what became of it. */
export interface MutantResult {
  /** fallow's mutant_id. */
  readonly id: string
  /** Relative to the git root. */
  readonly file: string
  /** fallow's, counted from 1: where the mutant starts. */
  readonly line: number
  readonly column: number
  readonly operator: string
  /** fallow's own description of the change, which can be a placeholder such as <expression>: not the source text. */
  readonly edit: string
  readonly status: Status
  readonly statusReason: string | null
  /** The test fallow names as the first to fail with the mutant in, in fallow's form; absent when none. */
  readonly killedBy?: string
  /** How long the mutant's tests took, in fallow's words; null when no test ran it (noCoverage, pruned). */
  readonly durationMs: number | null
}

/** A selected file fallow didn't mutate, and why, in fallow's words. */
export interface SkippedFile {
  readonly file: string
  readonly reason: string
}

/** What fallow's report comes to, in our terms. */
export interface Mutated {
  readonly version: string
  readonly mutants: ReadonlyArray<MutantResult>
  /**
   * The ids of the tests fallow named as a mutant's killer, in fallow's form: of every mutant it reported, any dropped
   * one in a test file included (review v4-4). Since fallow is given no test file's lines (review v4-5), it makes no
   * test helper's mutant, so a test whose only kills would be of one isn't named.
   */
  readonly killers: ReadonlyArray<string>
  /** Every mutant fallow listed, pending included. */
  readonly listed: number
  /** Those it ran: neither pending, nor without a test (noCoverage), nor pruned. */
  readonly run: number
  /** The pending mutants that fallow's time limits stopped: its per-mutant cap, or the run's time budget. */
  readonly notRun: number
  /** The pending mutants left out of the run: past --max (fallow's mutant limit), or its per-line limit. */
  readonly leftOut: number
  /** Whether some mutant is pending: then not every mutant ran. */
  readonly sampled: boolean
  readonly skipped: ReadonlyArray<SkippedFile>
  readonly warnings: ReadonlyArray<string>
  /** Whether fallow's own score gate (a minimum score in the committed fallow config) failed: its exit 1. */
  readonly scoreGateFailed: boolean
}

const Change = Schema.Struct({ from: Schema.String, to: Schema.String })

const FallowMutant = Schema.Struct({
  mutant_id: Schema.String,
  file: Schema.String,
  line: Schema.Int,
  column: Schema.Int,
  operator: Schema.String,
  change: Schema.optionalKey(Schema.NullOr(Change)),
  status: Schema.String,
  prune_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pending_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  killed_by: Schema.optionalKey(Schema.NullOr(Schema.String)),
  duration_ms: Schema.optionalKey(Schema.NullOr(Schema.Number))
})

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String))

/** The fields of `fallow mutation --format json` (schema 2) that the report uses; others are ignored. */
const FallowReport = Schema.Struct({
  kind: Schema.Literal("mutation"),
  version: Schema.String,
  completion: Schema.Struct({ status: Schema.String, reasons: Schema.Array(Schema.String) }),
  mutants: Schema.Array(FallowMutant),
  baseline_failures: Schema.Array(Schema.Struct({ file: optionalText, test_id: optionalText, message: optionalText })),
  skipped_files: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
  worktree: Schema.Struct({ changed_paths: Schema.Array(Schema.String) }),
  errors: Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String, mutant_id: optionalText }))
})
const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(FallowReport))

type FallowReport = typeof FallowReport.Type
type FallowMutant = typeof FallowMutant.Type

/** fallow's answer when a run fails: `--format json` puts it on stdout, with exit 2. */
const FallowError = Schema.Struct({ error: Schema.Literal(true), message: Schema.String })
const decodeError = Schema.decodeUnknownOption(Schema.fromJsonString(FallowError))

/** fallow's statuses that are ours by the same name. */
const isSame = Schema.is(Schema.Literals(["killed", "survived", "timeout"]))

/** fallow's statuses that are an error of ours: the mutant ran, and something other than a test's verdict decided it. */
const ERRORS = new Set(["runtime_error", "compile_error", "flaky", "equivalent", "not_killed_by_target"])

/** The run's message for a mutant, if fallow gave one in errors[]: the companion's runtime error, say. */
const messageFor = (report: FallowReport, id: string): Option.Option<string> =>
  Option.fromUndefinedOr(report.errors.find(({ mutant_id }) => mutant_id === id)?.message)

/** Our status of a mutant and its reason, as §5's table says; a status fallow adds later is an error with its name. */
const statusOf = (report: FallowReport, mutant: FallowMutant, project: string | undefined): Pick<MutantResult, "status" | "statusReason"> => {
  const { status } = mutant
  if (isSame(status)) {
    return { status, statusReason: null }
  }
  if (status === "no_coverage") {
    return { status: "noCoverage", statusReason: project === undefined ? "no test runs this line" : `no test in project ${oneLine(project)} runs this line` }
  }
  if (status === "pruned") {
    return { status: "pruned", statusReason: `pruned: ${mutant.prune_reason ?? "no reason given"}` }
  }
  if (ERRORS.has(status)) {
    return { status: "error", statusReason: Option.match(messageFor(report, mutant.mutant_id), { onNone: () => status, onSome: (said) => `${status}: ${oneLine(said)}` }) }
  }
  return { status: "error", statusReason: `fallow status ${oneLine(status)}` }
}

const toResult = (report: FallowReport, project: string | undefined) => (mutant: FallowMutant): MutantResult => {
  const result: MutantResult = {
    id: mutant.mutant_id,
    file: mutant.file,
    line: mutant.line,
    column: mutant.column,
    operator: mutant.operator,
    edit: mutant.change === undefined || mutant.change === null ? "" : `${mutant.change.from} → ${mutant.change.to}`,
    ...statusOf(report, mutant, project),
    durationMs: mutant.duration_ms ?? null
  }
  const killer = mutant.killed_by
  if (killer === undefined || killer === null) {
    return result
  }
  return { ...result, killedBy: killer }
}

const NOT_RUN = new Set(["pending", "no_coverage", "pruned"])

/** How fallow's pending mutants divide: stopped by a time limit (notRun), or left out by a mutant limit (leftOut). */
interface Pending {
  readonly capped: number
  readonly outOfTime: number
  readonly leftOut: number
}

/**
 * Why each pending mutant wasn't run. fallow names two reasons: its per-line limit (sampled-out, left out) and its
 * per-mutant time cap (mutant-time-cap, stopped). It names none for a mutant past --max-mutants or one the run's time
 * budget never reached; the run's completion reasons tell those apart: without time-budget they are all left out,
 * without mutant-limit they are all the time budget's, and with both, those that --max let in but that didn't run (max
 * less those that ran or met the cap) are the time budget's. Those that ran are counted in all of fallow's report, the
 * dropped mutants included, since each took a place of --max (review v4-5). A reason fallow adds later counts as
 * stopped: the mutant was meant to run.
 */
const reasonOf = ({ pending_reason }: FallowMutant) => pending_reason ?? null

const pendingOf = (report: FallowReport, all: FallowReport, max: number): Pending => {
  const pending = report.mutants.filter(({ status }) => status === "pending")
  const capped = pending.filter((mutant) => reasonOf(mutant) === "mutant-time-cap").length
  const sampledOut = pending.filter((mutant) => reasonOf(mutant) === "sampled-out").length
  const unnamed = pending.filter((mutant) => reasonOf(mutant) === null).length
  const other = pending.length - capped - sampledOut - unnamed
  const ran = all.mutants.filter(({ status }) => !NOT_RUN.has(status)).length
  const budgetLeft = !report.completion.reasons.includes("time-budget")
    ? 0
    : !report.completion.reasons.includes("mutant-limit")
    ? unnamed
    : Math.min(unnamed, Math.max(0, max - ran - capped))
  return { capped, outOfTime: budgetLeft + other, leftOut: sampledOut + unnamed - budgetLeft }
}

/** The one warning for mutants that fallow's time limits stopped, when any did. */
const timeWarning = ({ capped, outOfTime }: Pending): ReadonlyArray<string> =>
  capped + outOfTime === 0
    ? []
    : [
      `fallow's time cap stopped ${capped + outOfTime} mutant${capped + outOfTime === 1 ? "" : "s"} before they finished (${capped} at the per-mutant cap, ` +
      `mutation.mutantTimeCap in the committed fallow config; ${outOfTime} when the run's time budget ran out)`
    ]

const baselineWarning = ({ file, message, test_id }: FallowReport["baseline_failures"][number]): string =>
  `fallow: a test fails without a mutant (${oneLine(test_id ?? file ?? "outside any test file")}${message === undefined || message === null ? "" : `: ${oneLine(message, 200)}`}): the mutants it covers ran without it`

/**
 * The warning for the mutants fallow made in tests and in files that serve them (isTestSupport), which the report
 * leaves out (review v4-3 c, narrowed by review v4-4): their gaps are the harness's, not the code's. runFallow's patch
 * already keeps fallow from making them; this names any that a fallow mutating outside its --diff-file made. Every
 * other file fallow mutates stays, .vue and .svelte included.
 */
const droppedWarning = (dropped: ReadonlyArray<FallowMutant>): ReadonlyArray<string> => {
  if (dropped.length === 0) {
    return []
  }
  const files = [...new Set(dropped.map(({ file }) => oneLine(file, 200)))]
  const named = files.length > 5 ? `${files.slice(0, 5).join(", ")} and ${files.length - 5} more` : files.join(", ")
  return [
    `${dropped.length} mutant${dropped.length === 1 ? "" : "s"} fallow made in tests, declaration files and files under test/, tests/, ` +
    `testing/, fixtures/, dist/ or node_modules/ dropped from the report and its counts: ${named}`
  ]
}

/**
 * fallow's report in our terms (§5): the mutants it ran or couldn't, the pending ones counted only. Mutants in tests
 * and the files that serve them are left out before anything is counted, so the counts add up without them; their
 * killers still count. fallow makes none there since it is given a patch without them (runFallow); this stays for a
 * fallow that mutates outside its --diff-file.
 */
const mapReport = (all: FallowReport, code: number, { max, project }: Decoding): Mutated => {
  const report: FallowReport = { ...all, mutants: all.mutants.filter(({ file }) => !isTestSupport(file)) }
  const dropped = all.mutants.filter(({ file }) => isTestSupport(file))
  const pending = pendingOf(report, all, max)
  const changed = report.worktree.changed_paths
  return {
    version: report.version,
    mutants: report.mutants.filter(({ status }) => status !== "pending").map(toResult(report, project)),
    killers: all.mutants.flatMap(({ killed_by }) => killed_by ?? []),
    listed: report.mutants.length,
    run: report.mutants.filter(({ status }) => !NOT_RUN.has(status)).length,
    notRun: pending.capped + pending.outOfTime,
    leftOut: pending.leftOut,
    sampled: report.mutants.some(({ status }) => status === "pending"),
    skipped: report.skipped_files.map(({ path, reason }) => ({ file: path, reason })),
    warnings: [
      ...(changed.length === 0 ? [] : [`fallow: the tests changed files in the scratch clone (${changed.map((path) => oneLine(path)).join(", ")}): kills after it may be false`]),
      ...report.baseline_failures.map(baselineWarning),
      ...report.errors.filter(({ code }) => code !== "runtime-error").map(({ code, message }) => `fallow: ${oneLine(code)}: ${oneLine(message, 600)}`),
      ...timeWarning(pending),
      ...droppedWarning(dropped)
    ],
    scoreGateFailed: code === 1
  }
}

/** What a report is read with: the run's --max (0: all), and the vitest project it named, if it named one. */
interface Decoding {
  readonly max: number
  readonly project?: string | undefined
}

/**
 * What fallow says when its setup didn't start in time. With several vitest projects and none named, it starts them
 * all, which can take longer than its watchdog allows.
 */
const WATCHDOG = /watchdog/iu

const PROJECT_ADVICE = "with several vitest projects, pass --vitest-project <name> to run one"

/**
 * fallow's report from a run asked for at most max mutants (0: all) in project (none: every project): exit 0, or 1
 * when its score gate failed; anything else, or no report, is the end. A watchdog failure with no project named says
 * how to name one.
 */
export const decodeFallow = (result: ProcessResult, { max, project }: Decoding = { max: 0 }): Effect.Effect<Mutated, MutantsFailed> => {
  const report = result.code === 0 || result.code === 1 ? decodeReport(result.stdout) : Option.none()
  if (Option.isSome(report)) {
    return Effect.succeed(mapReport(report.value, result.code, { max, project }))
  }
  const said = oneLine(Option.match(decodeError(result.stdout), {
    onSome: ({ message }) => message,
    onNone: () => result.stderr.trim() || result.stdout.trim() || "no output"
  }), 600)
  const advice = project === undefined && WATCHDOG.test(said) ? `; ${PROJECT_ADVICE}` : ""
  return Effect.fail(new MutantsFailed({ message: `fallow mutation exited ${result.code}: ${said}${advice}` }))
}

/** fallow couldn't be found or started: there is no report of fallow's, so engine.version is null. */
class FallowNotStarted extends Schema.TaggedError<FallowNotStarted>()("FallowNotStarted", { message: Schema.String }) {}

const BinField = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])
const Manifest = Schema.Struct({ bin: Schema.optionalKey(BinField) })
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest))
const isString = Schema.is(Schema.String)

const isInside = (folder: string, path: string): boolean => {
  const from = relative(folder, path)
  return from !== "" && !from.startsWith("..") && !from.startsWith("/")
}

/**
 * The clone's own fallow: the one its @standard/rules depends on (packages/rules in the standard's own repository,
 * node_modules/@standard/rules in a generated project, through pnpm's virtual store), or else the one its root
 * package.json does. Never this program's own, which could be another version. A fallow outside the clone is refused.
 */
const fallowBin = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  const candidates = [join(folder, "packages/rules/package.json"), join(folder, "node_modules/@standard/rules/package.json"), join(folder, "package.json")]
  const from = yield* Effect.findFirst(candidates, (path) => files.exists(path))
  if (Option.isNone(from)) {
    return yield* new FallowNotStarted({ message: "the scratch clone has no package.json to find fallow from" })
  }
  const real = yield* files.realPath(from.value)
  const manifestPath = yield* Effect.try({
    try: () => createRequire(real).resolve("fallow/package.json"),
    catch: () => new FallowNotStarted({ message: `fallow isn't installed in the scratch clone (from ${relative(folder, from.value)})` })
  })
  const realManifest = yield* files.realPath(manifestPath)
  const root = yield* files.realPath(folder)
  if (!isInside(root, realManifest)) {
    return yield* new FallowNotStarted({ message: `the scratch clone's fallow is outside it: ${oneLine(realManifest)}` })
  }
  const bin = Option.flatMap(decodeManifest(yield* files.read(realManifest)), ({ bin }) =>
    Option.fromUndefinedOr(isString(bin) ? bin : bin?.["fallow"]))
  if (Option.isNone(bin)) {
    return yield* new FallowNotStarted({ message: "the scratch clone's fallow has no bin named fallow" })
  }
  return join(dirname(realManifest), bin.value)
}, Effect.catchTag("FileError", ({ message }) => Effect.fail(new FallowNotStarted({ message: `fallow couldn't be found: ${message}` }))))

/**
 * What fallow is asked: the lines patch adds since the merge-base, at most max covered mutants (0: all). patch leaves
 * out the tests and the files that serve them (review v4-5): fallow ranks a test helper's mutants with the rest, and
 * each one it ran took a place of --max, so on this repository's own branch all 60 went to dropped mutants.
 */
interface Asked {
  readonly mergeBase: string
  readonly max: number
  readonly patch: string
}

/**
 * How long fallow mutation may run before it and what it started are stopped. fallow's time budget is its
 * --time-budget flag, which mutants doesn't pass (fallow 3.52.0's config has no such key), and a run of every mutant
 * of a large branch can take an hour; one still running after this is stuck.
 */
const FALLOW_LIMIT = "4 hours"

/**
 * fallow mutation in the clone, once, with the environment of the tests and a temporary folder of its own. The
 * project's committed fallow config stays in force: its scope, per-line limit and time cap. --changed-since still
 * picks the files fallow reads; --diff-file, the patch, the lines it mutates (fallow's --help: "the diff filter wins
 * for finding scope"). An empty patch, a branch that changes only tests, makes no mutant.
 */
export const runFallow = Effect.fnUntraced(function*(vitest: Vitest, { max, mergeBase, patch }: Asked) {
  const bin = yield* fallowBin(vitest.folder)
  const temporary = yield* folderForTests
  const diffFile = join(yield* folderForTests, "mutated.diff")
  yield* (yield* Files).write(diffFile, patch)
  const args = [
    bin,
    "mutation",
    "--changed-since",
    mergeBase,
    "--diff-file",
    diffFile,
    ...(max === 0 ? [] : ["--max-mutants", String(max)]),
    ...Option.match(vitest.project, { onNone: () => [], onSome: (name) => ["--runner-project", name] }),
    "--no-cache",
    "--format",
    "json",
    "--quiet"
  ]
  const [cmd, command] = forTests(temporary, "node", args)
  const ended = yield* vitest.children.run(cmd, command, vitest.folder).pipe(
    Effect.catchTag("ProcessFailed", ({ message }) => Effect.fail(new FallowNotStarted({ message: `fallow couldn't start: ${oneLine(message)}` }))),
    Effect.timeoutOption(FALLOW_LIMIT)
  )
  if (Option.isNone(ended)) {
    return yield* new MutantsFailed({ message: `fallow mutation was stopped after ${FALLOW_LIMIT}; a smaller --max ends it sooner` })
  }
  return yield* decodeFallow(ended.value, { max, project: Option.getOrUndefined(vitest.project) })
}, Effect.scoped, Effect.catchTag("FileError", ({ message }) => Effect.fail(new MutantsFailed({ message: `scratch folder failed: ${message}` }))))
