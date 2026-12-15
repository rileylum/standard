import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"
import { Effect, Option, Schema } from "effect"
import { Files } from "../platform/index.ts"
import type { ProcessResult } from "../platform/index.ts"
import { forTests } from "./env.ts"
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
  /** Every mutant fallow listed, pending included. */
  readonly listed: number
  /** Those it ran: neither pending, nor without a test (noCoverage), nor pruned. */
  readonly run: number
  /** The pending mutants that fallow's time cap stopped. */
  readonly notRun: number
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
const statusOf = (report: FallowReport, mutant: FallowMutant): Pick<MutantResult, "status" | "statusReason"> => {
  const { status } = mutant
  if (isSame(status)) {
    return { status, statusReason: null }
  }
  if (status === "no_coverage") {
    return { status: "noCoverage", statusReason: "no test runs this line" }
  }
  if (status === "pruned") {
    return { status: "pruned", statusReason: `pruned: ${mutant.prune_reason ?? "no reason given"}` }
  }
  if (ERRORS.has(status)) {
    return { status: "error", statusReason: Option.match(messageFor(report, mutant.mutant_id), { onNone: () => status, onSome: (said) => `${status}: ${oneLine(said)}` }) }
  }
  return { status: "error", statusReason: `fallow status ${oneLine(status)}` }
}

const toResult = (report: FallowReport) => (mutant: FallowMutant): MutantResult => {
  const result: MutantResult = {
    id: mutant.mutant_id,
    file: mutant.file,
    line: mutant.line,
    column: mutant.column,
    operator: mutant.operator,
    edit: mutant.change === undefined || mutant.change === null ? "" : `${mutant.change.from} → ${mutant.change.to}`,
    ...statusOf(report, mutant),
    durationMs: mutant.duration_ms ?? null
  }
  const killer = mutant.killed_by
  if (killer === undefined || killer === null) {
    return result
  }
  return { ...result, killedBy: killer }
}

const NOT_RUN = new Set(["pending", "no_coverage", "pruned"])

const baselineWarning = ({ file, message, test_id }: FallowReport["baseline_failures"][number]): string =>
  `fallow: a test fails without a mutant (${oneLine(test_id ?? file ?? "outside any test file")}${message === undefined || message === null ? "" : `: ${oneLine(message, 200)}`}): the mutants it covers ran without it`

/** fallow's report in our terms (§5): the mutants it ran or couldn't, the pending ones counted only. */
const mapReport = (report: FallowReport, code: number): Mutated => {
  const pending = report.mutants.filter(({ status }) => status === "pending")
  const capped = pending.filter(({ pending_reason }) => pending_reason === "mutant-time-cap").length
  const stoppedByTime = capped > 0 || report.completion.reasons.includes("time-budget")
  const changed = report.worktree.changed_paths
  return {
    version: report.version,
    mutants: report.mutants.filter(({ status }) => status !== "pending").map(toResult(report)),
    listed: report.mutants.length,
    run: report.mutants.filter(({ status }) => !NOT_RUN.has(status)).length,
    notRun: capped,
    sampled: pending.length > 0,
    skipped: report.skipped_files.map(({ path, reason }) => ({ file: path, reason })),
    warnings: [
      ...(changed.length === 0 ? [] : [`fallow: the tests changed files in the scratch clone (${changed.map((path) => oneLine(path)).join(", ")}): kills after it may be false`]),
      ...report.baseline_failures.map(baselineWarning),
      ...report.errors.filter(({ code }) => code !== "runtime-error").map(({ code, message }) => `fallow: ${oneLine(code)}: ${oneLine(message, 600)}`),
      ...(stoppedByTime
        ? [`fallow's time cap stopped the run before every mutant ran (${capped} pending at the cap): the committed fallow config sets it (mutation.mutantTimeCap, mutation.timeBudget)`]
        : [])
    ],
    scoreGateFailed: code === 1
  }
}

/** fallow's report from a run: exit 0, or 1 when its score gate failed; anything else, or no report, is the end. */
export const decodeFallow = (result: ProcessResult): Effect.Effect<Mutated, MutantsFailed> => {
  const report = result.code === 0 || result.code === 1 ? decodeReport(result.stdout) : Option.none()
  if (Option.isSome(report)) {
    return Effect.succeed(mapReport(report.value, result.code))
  }
  const said = Option.match(decodeError(result.stdout), {
    onSome: ({ message }) => message,
    onNone: () => result.stderr.trim() || result.stdout.trim() || "no output"
  })
  return Effect.fail(new MutantsFailed({ message: `fallow mutation exited ${result.code}: ${oneLine(said, 600)}` }))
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

/** What fallow is asked: the changed lines since the merge-base, at most max covered mutants (0: all). */
interface Asked {
  readonly mergeBase: string
  readonly max: number
}

/**
 * fallow mutation in the clone, once, with the environment of the tests and a temporary folder of its own. The
 * project's committed fallow config stays in force: its scope, per-line limit and time cap.
 */
export const runFallow = Effect.fnUntraced(function*(vitest: Vitest, { max, mergeBase }: Asked) {
  const bin = yield* fallowBin(vitest.folder)
  const temporary = yield* folderForTests
  const args = [
    bin,
    "mutation",
    "--changed-since",
    mergeBase,
    ...(max === 0 ? [] : ["--max-mutants", String(max)]),
    ...Option.match(vitest.project, { onNone: () => [], onSome: (name) => ["--runner-project", name] }),
    "--no-cache",
    "--format",
    "json",
    "--quiet"
  ]
  const [cmd, command] = forTests(temporary, "node", args)
  const result = yield* vitest.children.run(cmd, command, vitest.folder).pipe(
    Effect.catchTag("ProcessFailed", ({ message }) => Effect.fail(new FallowNotStarted({ message: `fallow couldn't start: ${oneLine(message)}` })))
  )
  return yield* decodeFallow(result)
}, Effect.scoped, Effect.catchTag("FileError", ({ message }) => Effect.fail(new MutantsFailed({ message: `scratch folder failed: ${message}` }))))
