import { Effect, Option, Schema } from "effect"
import type { EngineFailed, FunctionComplexity } from "../../findings/index.ts"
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
 * The complexity reading: fallow health lists only functions over its limits, so limits of 0 list every function, and
 * --report-only keeps that from failing the run. The breakdown gives each decision point's nesting. --no-production
 * keeps test functions in the list when FALLOW_PRODUCTION or FALLOW_PRODUCTION_HEALTH is set, which would drop them.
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
    ...COMMON
  ]
}

const MeasuredFunction = Schema.Struct({
  path: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  line: Schema.Int,
  col: Schema.Int,
  cognitive: Schema.Int,
  cyclomatic: Schema.Int,
  line_count: Schema.Int,
  param_count: Schema.Int,
  /** The function's decision points; fallow leaves it out when there are none. */
  contributions: Schema.optionalKey(Schema.Array(Schema.Struct({ nesting: Schema.Int })))
})

/** The fields of `fallow health --format json` the reading uses; others are ignored. */
const HealthOutput = Schema.Struct({ findings: Schema.Array(MeasuredFunction) })
const decodeHealth = Schema.decodeUnknownEffect(Schema.fromJsonString(HealthOutput))

const toFunction = (measured: typeof MeasuredFunction.Type): FunctionComplexity => ({
  file: measured.path,
  name: measured.name,
  line: measured.line,
  col: measured.col + 1,
  cognitive: measured.cognitive,
  cyclomatic: measured.cyclomatic,
  nesting: (measured.contributions ?? []).reduce((deepest, { nesting }) => Math.max(deepest, nesting), 0),
  lines: measured.line_count,
  params: measured.param_count
})

/** Reads the complexity reading's JSON, in fallow's order; exits 0 and 1 carry it, anything else is EngineFailed. */
export const decodeComplexity = (
  result: ProcessResult
): Effect.Effect<ReadonlyArray<FunctionComplexity>, EngineFailed> => {
  if (result.code !== 0 && result.code !== 1) {
    return Effect.fail(failed(`fallow health exited ${result.code}: ${toolError(result)}`))
  }
  return decodeHealth(result.stdout).pipe(
    Effect.mapError((error) => failed(`unreadable fallow health output (exit ${result.code}): ${error.message}`)),
    Effect.map((output) => output.findings.map(toFunction))
  )
}

/**
 * The complexity of every function in the project, unsorted. It writes the same .standard/fallow.json as the engine
 * (make), so it must not run while the engine does.
 */
export const functionComplexity = (
  map: StandardMap,
  root: string,
  packageRoots: ReadonlyArray<string> = [],
  worktrees: ReadonlyArray<string> = []
): Effect.Effect<ReadonlyArray<FunctionComplexity>, EngineFailed, Process | Files> =>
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
