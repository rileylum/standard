import { Effect, Option, Result, Schema } from "effect"
import { withOxlint } from "../../findings/index.ts"
import type { ComplexityReading, EngineFailed, FallowFunction, OxlintFunction } from "../../findings/index.ts"
import { renderConfig, toFallowConfig } from "../../map/index.ts"
import type { StandardMap } from "../../map/index.ts"
import { Files, Process } from "../../platform/index.ts"
import type { PackageBin, ProcessResult } from "../../platform/index.ts"
import { failure } from "../engine/index.ts"
import type { ToolCommand } from "../engine/index.ts"

// What every fallow run shares. It lives here, not in index.ts, because index.ts re-exports this file and importing
// back from it would be a cycle.

export const ENGINE = "fallow"

/** The config check generates for fallow, relative to the consumer root. It is git-ignored and never edited. */
export const CONFIG_FILE = ".standard/fallow.json"

export const BIN: PackageBin = { pkg: "fallow", bin: "fallow" }
export const COMMON = ["--format", "json", "--quiet", "--no-cache"] as const

/** fallow's answer when its config can't be loaded. */
const ConfigError = Schema.Struct({ error: Schema.Literal(true), message: Schema.String })
const decodeConfigError = Schema.decodeUnknownOption(Schema.fromJsonString(ConfigError))

export const failed = failure(ENGINE)

export const toolError = (result: ProcessResult): string => {
  return Option.match(decodeConfigError(result.stdout), {
    onSome: (reported) => reported.message,
    onNone: () => result.stderr.trim() || result.stdout.trim()
  })
}

export const join = (root: string, path: string) => `${root.replace(/\/+$/, "")}/${path}`

/**
 * fallow's part of the complexity reading: fallow health lists only functions over its limits, so limits of 0 list
 * every function, and --report-only keeps that from failing the run. The breakdown gives each decision point's nesting,
 * and --file-scores each file's fan-in. --no-production keeps test functions in the list when FALLOW_PRODUCTION or
 * FALLOW_PRODUCTION_HEALTH is set, which would drop them.
 */
export const complexityCommand: ToolCommand = {
  bin: BIN,
  args: [
    "health",
    "-c",
    CONFIG_FILE,
    "--complexity",
    "--complexity-breakdown",
    "--max-cognitive",
    "0",
    "--max-cyclomatic",
    "0",
    "--report-only",
    "--no-production",
    "--file-scores",
    ...COMMON
  ]
}

const MeasuredFunction = Schema.Struct({
  path: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  line: Schema.Int,
  col: Schema.Int,
  cognitive: Schema.Int,
  line_count: Schema.Int,
  param_count: Schema.Int,
  /** The function's decision points; fallow leaves it out when there are none. */
  contributions: Schema.optionalKey(Schema.Array(Schema.Struct({ nesting: Schema.Int })))
})

/**
 * The fields of `fallow health --format json` the reading uses; others are ignored. fallow's own cyclomatic count is
 * one of them: the list shows oxlint's, which is the one check has a limit on.
 */
const HealthOutput = Schema.Struct({
  findings: Schema.Array(MeasuredFunction),
  /** How many files import each file; fallow leaves it out when the project has no functions. */
  file_scores: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.NonEmptyString, fan_in: Schema.Int })))
})
const decodeHealth = Schema.decodeUnknownEffect(Schema.fromJsonString(HealthOutput))

const toFunctions = ({ file_scores: scores = [], findings }: typeof HealthOutput.Type): ReadonlyArray<FallowFunction> => {
  const fanIn = new Map(scores.map((file) => [file.path, file.fan_in]))
  return findings.map((measured) => ({
    file: measured.path,
    name: measured.name,
    line: measured.line,
    col: measured.col + 1,
    cognitive: measured.cognitive,
    nesting: (measured.contributions ?? []).reduce((deepest, { nesting }) => Math.max(deepest, nesting), 0),
    lines: measured.line_count,
    params: measured.param_count,
    fileFanIn: fanIn.get(measured.path) ?? null
  }))
}

/** Reads fallow health's JSON, in fallow's order; exits 0 and 1 carry it, anything else is EngineFailed. */
export const decodeComplexity = (result: ProcessResult): Effect.Effect<ReadonlyArray<FallowFunction>, EngineFailed> => {
  if (result.code !== 0 && result.code !== 1) {
    return Effect.fail(failed(`fallow health exited ${result.code}: ${toolError(result)}`))
  }
  return decodeHealth(result.stdout).pipe(
    Effect.mapError((error) => failed(`unreadable fallow health output (exit ${result.code}): ${error.message}`)),
    Effect.map(toFunctions)
  )
}

/** Every function in the project as fallow lists it, unsorted. */
const listFunctions = (
  map: StandardMap,
  root: string,
  packageRoots: ReadonlyArray<string>,
  worktrees: ReadonlyArray<string>
): Effect.Effect<ReadonlyArray<FallowFunction>, EngineFailed, Process | Files> =>
  Effect.gen(function*() {
    const process = yield* Process
    const files = yield* Files
    const config = renderConfig(toFallowConfig(map, packageRoots, worktrees))
    return yield* files.write(join(root, CONFIG_FILE), config).pipe(
      Effect.andThen(process.runBin(complexityCommand.bin, complexityCommand.args, root)),
      Effect.mapError((error) => failed(error.message)),
      Effect.flatMap(decodeComplexity)
    )
  })

/** Every function in the project at root as oxlint reports it, the worktrees' folders left out. */
type OxlintReading = (
  root: string,
  worktrees: ReadonlyArray<string>
) => Effect.Effect<ReadonlyArray<OxlintFunction>, EngineFailed, Process | Files>

/**
 * The complexity of every function in the project, unsorted: fallow's list, with the numbers the oxlint reading gives.
 * Both engines run at once. Without oxlint's numbers there is still a list, which says why they are missing; without
 * fallow's there is none. It writes the same .standard/fallow.json as the engine (make), so it must not run while the
 * engine does.
 */
export const functionComplexity = (oxlint: OxlintReading) =>
(
  map: StandardMap,
  root: string,
  packageRoots: ReadonlyArray<string> = [],
  worktrees: ReadonlyArray<string> = []
): Effect.Effect<ComplexityReading, EngineFailed, Process | Files> =>
  Effect.all([listFunctions(map, root, packageRoots, worktrees), Effect.result(oxlint(root, worktrees))], {
    concurrency: "unbounded"
  }).pipe(
    Effect.map(([listed, reported]) =>
      Result.match(reported, {
        onFailure: ({ message }) => ({ ...withOxlint(listed, []), oxlintUnavailable: message }),
        onSuccess: (functions) => withOxlint(listed, functions)
      })
    )
  )
