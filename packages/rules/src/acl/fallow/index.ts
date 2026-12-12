import { Effect, Option, Record, Schema } from "effect"
import type { Engine, EngineContext, EngineFailed, Finding, Severity } from "../../findings/index.ts"
import { MAP_FILE, renderConfig, toEdgesConfig, toFallowConfig, zoneOwner } from "../../map/index.ts"
import type { StandardMap } from "../../map/index.ts"
import { Files, Process } from "../../platform/index.ts"
import type { PackageBin, ProcessResult } from "../../platform/index.ts"
import { failure } from "../engine/index.ts"
import type { ToolCommand } from "../engine/index.ts"
import { CHECK_KINDS, HAND_WRITTEN_DOCS } from "./kinds.ts"
import type { CheckKey } from "./kinds.ts"

export { CHECK_KINDS, HAND_WRITTEN_DOCS, RULE_IDS } from "./kinds.ts"

const ENGINE = "fallow"

/** Where check writes the generated configs, relative to the consumer root. Both are git-ignored and never edited. */
export const CONFIG_FILE = ".standard/fallow.json"
export const EDGES_CONFIG_FILE = ".standard/fallow-edges.json"

const BIN: PackageBin = { pkg: "fallow", bin: "fallow" }
const COMMON = ["--format", "json", "--quiet", "--no-cache"] as const

/** Bare fallow (unused code, duplication, complexity, boundaries) on the generated config; baseRef narrows it. */
export const command = (baseRef?: string): ToolCommand => ({
  bin: BIN,
  args: ["-c", CONFIG_FILE, ...COMMON, ...(baseRef === undefined ? [] : ["--changed-since", baseRef])]
})

/** The edges pass: boundaries only, every allow list empty, always the whole project. */
export const edgesCommand: ToolCommand = {
  bin: BIN,
  args: ["architecture", "-c", EDGES_CONFIG_FILE, ...COMMON]
}

const FallowSeverity = Schema.NullOr(Schema.Literals(["error", "warn"]))

const Action = Schema.Struct({ type: Schema.String, description: Schema.optionalKey(Schema.String) })

/** A place an item points to. Some kinds (duplicate_export_aliases) give it no path: it's in the item's own file. */
const Site = Schema.Struct({ path: Schema.optionalKey(Schema.String), line: Schema.Int, col: Schema.Int })

const BoundaryViolation = Schema.Struct({
  from_path: Schema.String,
  to_path: Schema.String,
  from_zone: Schema.String,
  to_zone: Schema.String,
  line: Schema.Int,
  col: Schema.Int,
  reason: Schema.optionalKey(Schema.String),
  public_files: Schema.optionalKey(Schema.Array(Schema.String)),
  effective_severity: Schema.optionalKey(FallowSeverity)
})
type BoundaryViolation = typeof BoundaryViolation.Type

const CoverageViolation = Schema.Struct({
  path: Schema.String,
  effective_severity: Schema.optionalKey(FallowSeverity)
})

/** The fields check reads from any other `check.*` finding; each kind carries a subset. */
const CheckItem = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(Schema.Int),
  col: Schema.optionalKey(Schema.Int),
  export_name: Schema.optionalKey(Schema.String),
  local_name: Schema.optionalKey(Schema.String),
  export_names: Schema.optionalKey(Schema.Array(Schema.String)),
  parent_name: Schema.optionalKey(Schema.String),
  member_name: Schema.optionalKey(Schema.String),
  specifier: Schema.optionalKey(Schema.String),
  package_name: Schema.optionalKey(Schema.String),
  binary_name: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  locations: Schema.optionalKey(Schema.Array(Site)),
  imported_from: Schema.optionalKey(Schema.Array(Site)),
  used_in: Schema.optionalKey(Schema.Array(Site)),
  actions: Schema.optionalKey(Schema.Array(Action)),
  effective_severity: Schema.optionalKey(FallowSeverity)
})
type CheckItem = typeof CheckItem.Type

const CheckItems = Schema.optionalKey(Schema.Array(CheckItem))

const checkFields = Record.map(CHECK_KINDS, () => CheckItems)

const Check = Schema.Struct({
  boundary_violations: Schema.optionalKey(Schema.Array(BoundaryViolation)),
  boundary_coverage_violations: Schema.optionalKey(Schema.Array(CoverageViolation)),
  ...checkFields
})

const HealthFinding = Schema.Struct({
  path: Schema.String,
  name: Schema.optionalKey(Schema.String),
  line: Schema.Int,
  col: Schema.Int,
  exceeded: Schema.Literals(["cyclomatic", "cognitive", "both", "crap", "cyclomatic_crap", "cognitive_crap", "all", "file_lines"]),
  cyclomatic: Schema.optionalKey(Schema.Int),
  cognitive: Schema.optionalKey(Schema.Int),
  effective_severity: Schema.optionalKey(FallowSeverity)
})
type HealthFinding = typeof HealthFinding.Type

const CloneGroup = Schema.Struct({
  instances: Schema.Array(
    Schema.Struct({ file: Schema.String, start_line: Schema.Int, end_line: Schema.Int, start_col: Schema.Int })
  ),
  line_count: Schema.Int
})
type CloneGroup = typeof CloneGroup.Type

/** The fields of bare `fallow --format json` that check reads; others are ignored. */
export const Output = Schema.Struct({
  kind: Schema.Literal("combined"),
  check: Schema.optionalKey(Check),
  dupes: Schema.optionalKey(Schema.Struct({ clone_groups: Schema.Array(CloneGroup) })),
  health: Schema.optionalKey(Schema.Struct({ findings: Schema.Array(HealthFinding) }))
})
type Output = typeof Output.Type

/** The fields of `fallow architecture --format json` the edges pass reads. */
const ArchitectureOutput = Schema.Struct({
  boundary_violations: Schema.optionalKey(Schema.Array(BoundaryViolation))
})
type ArchitectureOutput = typeof ArchitectureOutput.Type

/** fallow's answer when its config can't be loaded. */
const ConfigError = Schema.Struct({ error: Schema.Literal(true), message: Schema.String })

const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(Output))
const decodeArchitecture = Schema.decodeUnknownEffect(Schema.fromJsonString(ArchitectureOutput))
const decodeConfigError = Schema.decodeUnknownOption(Schema.fromJsonString(ConfigError))

const failed = failure(ENGINE)

const severityOf = (value: "error" | "warn" | null | undefined): Severity => value === "warn" ? "warning" : "error"

const toolError = (result: ProcessResult): string => {
  return Option.match(decodeConfigError(result.stdout), {
    onSome: (reported) => reported.message,
    onNone: () => result.stderr.trim() || result.stdout.trim()
  })
}

// Boundary findings: standard:forbidden-dependency and standard:unmapped-file, with fixes specific to the import.

interface Described {
  readonly message: string
  readonly fix: string
}

const describeTestImport = (violation: BoundaryViolation, module: string, target: string): Described =>
  violation.reason === "internal_file" || target === module
    ? {
      message: `A test in ${module} imports ${violation.to_path}, which is internal to ${target}.`,
      fix: `Test through ${module}'s index.ts and testing/ only; behaviour you can't reach there isn't public.`
    }
    : {
      message: `A test in ${module} imports ${target}; a module's tests may use only its own index.ts and testing/, and the testing/ of modules it may use.`,
      fix: `Test ${module} through its index.ts, and give it fakes for ${target} through ${module}/testing/.`
    }

/** How a finding names the side of an import that a generated zone stands for. */
const IMPORTER = {
  module: (module: string) => module,
  test: (module: string) => `${module}'s tests`,
  testing: (module: string) => `${module}/testing/`,
  config: (module: string) => module
} satisfies { readonly [part in ReturnType<typeof zoneOwner>["part"]]: (module: string) => string }

/**
 * An import into or out of the tool-config zone (P12). No mayUse can name the zone, so the fix moves the shared code
 * into a module rather than widening the map.
 */
const describeConfigImport = (violation: BoundaryViolation, from: string, to: string, intoConfig: boolean): Described =>
  intoConfig
    ? {
      message: `${from} imports ${violation.to_path}, a tool config, which no module may import.`,
      fix: `Move what ${from} needs out of the config into a module ${from} may use, and import it from there.`
    }
    : {
      message: `The tool config ${violation.from_path} imports ${violation.to_path}, in ${to}; a tool config may import no module.`,
      fix: "Keep the config to its tool's settings and packages from npm; code a module needs belongs in that module."
    }

const describeBoundary = (violation: BoundaryViolation): Described => {
  const from = zoneOwner(violation.from_zone)
  const to = zoneOwner(violation.to_zone)
  if (to.part === "config") {
    return describeConfigImport(violation, IMPORTER[from.part](from.module), to.module, true)
  }
  if (from.part === "config") {
    return describeConfigImport(violation, violation.from_path, to.module, false)
  }
  if (from.part === "test") {
    return describeTestImport(violation, from.module, to.module)
  }
  const source = from.part === "testing" ? `${from.module}/testing/` : from.module
  if (to.part !== "module") {
    return {
      message: `${source} imports ${violation.to_path}, which belongs to ${to.module}'s tests.`,
      fix: `Import ${to.module}'s public entry instead; test helpers are for ${to.module}'s own tests.`
    }
  }
  if (violation.reason === "internal_file") {
    const entry = violation.public_files?.[0] ?? `${to.module}'s index.ts`
    return {
      message: `${source} imports ${violation.to_path}, which is internal to ${to.module}; only ${entry} is public.`,
      fix: `Import from ${entry} instead; if it lacks what you need, ${to.module} must export it there.`
    }
  }
  return {
    message: `${source} imports ${to.module}, which standard.json does not allow.`,
    fix:
      `Depend on an allowed module instead; if ${from.module} really needs ${to.module}, add the edge to standard.json's mayUse, which is a reviewed change to the map.`
  }
}

const boundaryFinding = (violation: BoundaryViolation): Finding => ({
  engine: "standard",
  rule: "forbidden-dependency",
  file: violation.from_path,
  line: violation.line,
  col: violation.col + 1,
  severity: severityOf(violation.effective_severity),
  ...describeBoundary(violation)
})

const folderOf = (path: string): string => path.includes("/") ? `${path.slice(0, path.lastIndexOf("/"))}/` : path

const coverageFinding = (violation: typeof CoverageViolation.Type): Finding => ({
  engine: "standard",
  rule: "unmapped-file",
  file: violation.path,
  severity: severityOf(violation.effective_severity),
  message: `${folderOf(violation.path)} is in no module.`,
  fix:
    "Move it into an existing module; if it is a tool config (*.config.*), to the project root or a workspace package's root, where it is exempt; or declare a new module for it in standard.json, which is a reviewed change to the map. If it is a tool config already at a package's root, pnpm-workspace.yaml has no packages: glob for that package, or a packages: glob check can't match; see --warnings."
})

// Every other check.* kind becomes fallow:<issue id>.

/** Actions that weaken the check (suppress, add to fallow's ignore config) are never offered as the fix. */
const fixOf = (actions: ReadonlyArray<typeof Action.Type> | undefined): string | undefined =>
  actions?.find((action) => !action.type.startsWith("suppress") && action.type !== "add-to-config")?.description

const detailOf = (item: CheckItem): string | undefined => {
  if (item.member_name !== undefined) {
    return item.parent_name === undefined ? item.member_name : `${item.parent_name}.${item.member_name}`
  }
  if (item.files !== undefined) {
    return item.files.join(" → ")
  }
  if (item.local_name !== undefined && item.export_names !== undefined) {
    return `${item.local_name}, exported as ${item.export_names.join(" and ")}`
  }
  return item.export_name ?? item.specifier ?? item.package_name ?? item.binary_name
}

/** Where an item without a path of its own points: its first location, import site or use. */
const siteOf = (item: CheckItem): typeof Site.Type | undefined =>
  item.locations?.[0] ?? item.imported_from?.[0] ?? item.used_in?.[0]

/** A line and a 0-based column as a finding's position, with the column made 1-based like tsc's. */
const positionOf = (at: { readonly line?: number | undefined; readonly col?: number | undefined }): Pick<Finding, "line" | "col"> => {
  if (at.line === undefined) {
    return {}
  }
  return at.col === undefined ? { line: at.line } : { line: at.line, col: at.col + 1 }
}

const locationOf = (item: CheckItem): Pick<Finding, "file" | "line" | "col"> => {
  const site = siteOf(item)
  const at = item.path === undefined && site !== undefined ? site : item
  return { file: item.path ?? site?.path ?? item.files?.[0] ?? "package.json", ...positionOf(at) }
}

const withFix = (fix: string | undefined): Pick<Finding, "fix"> => fix === undefined ? {} : { fix }


const checkFindings = (key: CheckKey, items: ReadonlyArray<CheckItem>): ReadonlyArray<Finding> => {
  const kind = CHECK_KINDS[key]
  return items.map((item) => {
    const detail = detailOf(item)
    return {
      engine: ENGINE,
      rule: kind.id,
      ...locationOf(item),
      severity: severityOf(item.effective_severity),
      message: detail === undefined ? `${kind.description}.` : `${kind.description}: ${detail}.`,
      // A hand-written doc's fix is the standard's advice (R7's for unused-file), so it replaces fallow's action.
      ...withFix(HAND_WRITTEN_DOCS.has(kind.id) ? undefined : fixOf(item.actions))
    }
  })
}

type HealthRule = "high-cyclomatic-complexity" | "high-cognitive-complexity" | "long-file"

/** The rules a health finding breaks. CRAP is off in fallow/base.json, though fallow still names it in `exceeded`. */
const healthRules = (exceeded: HealthFinding["exceeded"]): ReadonlyArray<HealthRule> => {
  switch (exceeded) {
    case "cyclomatic":
    case "cyclomatic_crap":
      return ["high-cyclomatic-complexity"]
    case "cognitive":
    case "cognitive_crap":
      return ["high-cognitive-complexity"]
    case "both":
    case "all":
      return ["high-cyclomatic-complexity", "high-cognitive-complexity"]
    case "file_lines":
      return ["long-file"]
    case "crap":
      return []
  }
}

const healthMessage = (finding: HealthFinding, rule: HealthRule): string => {
  const subject = finding.name ?? "This function"
  switch (rule) {
    case "high-cognitive-complexity":
      return `${subject} has cognitive complexity ${finding.cognitive ?? "above the limit"}; the limit is 15.`
    case "high-cyclomatic-complexity":
      return `${subject} has cyclomatic complexity ${finding.cyclomatic ?? "above the limit"}; the limit is 20.`
    case "long-file":
      return "The file is longer than fallow's file-length limit."
  }
}

const healthFindings = (finding: HealthFinding): ReadonlyArray<Finding> =>
  healthRules(finding.exceeded).map((rule) => ({
    engine: ENGINE,
    rule,
    file: finding.path,
    line: finding.line,
    col: finding.col + 1,
    severity: severityOf(finding.effective_severity),
    message: healthMessage(finding, rule)
  }))

const cloneFindings = (group: CloneGroup): ReadonlyArray<Finding> =>
  group.instances.map((instance, index) => {
    const others = group.instances
      .filter((_, other) => other !== index)
      .map((other) => `${other.file}:${other.start_line}`)
    return {
      engine: ENGINE,
      rule: "code-duplication",
      file: instance.file,
      line: instance.start_line,
      col: instance.start_col + 1,
      severity: "error",
      message: `Lines ${instance.start_line}–${instance.end_line} (${group.line_count} lines) duplicate ${others.join(", ")}.`
    }
  })

const byLocation = (a: Finding, b: Finding): number =>
  a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || (a.col ?? 0) - (b.col ?? 0) ||
  a.rule.localeCompare(b.rule)

/** The findings in a decoded fallow output, sorted by file and position. */
const findingsOf = (output: Output): ReadonlyArray<Finding> => {
  const check = output.check
  const fromCheck = check === undefined ? [] : [
    ...(check.boundary_violations ?? []).map(boundaryFinding),
    ...(check.boundary_coverage_violations ?? []).map(coverageFinding),
    ...Record.keys(CHECK_KINDS).flatMap((key) => checkFindings(key, check[key] ?? []))
  ]
  return [
    ...fromCheck,
    ...(output.health?.findings ?? []).flatMap(healthFindings),
    ...(output.dupes?.clone_groups ?? []).flatMap(cloneFindings)
  ].sort(byLocation)
}

/**
 * Turns bare fallow's JSON into findings. Exits 0 and 1 carry JSON (bare fallow exits 0 even with error findings);
 * exit 2 is a config or load error, and that or anything unreadable is EngineFailed.
 */
export const decode = (result: ProcessResult): Effect.Effect<ReadonlyArray<Finding>, EngineFailed> => {
  if (result.code !== 0 && result.code !== 1) {
    return Effect.fail(failed(`fallow exited ${result.code}: ${toolError(result)}`))
  }
  return decodeOutput(result.stdout).pipe(
    Effect.mapError((error) => failed(`unreadable fallow output (exit ${result.code}): ${error.message}`)),
    Effect.map(findingsOf)
  )
}

export interface Edge {
  readonly from: string
  readonly to: string
}

/**
 * The module-to-module edges in an edges-pass output; imports from tests and testing/ are not uses, and imports to or
 * from the tool-config zone aren't edges of the map (the main pass reports them).
 */
const edgesOf = (output: ArchitectureOutput): ReadonlyArray<Edge> => {
  const seen = new Map<string, Edge>()
  for (const violation of output.boundary_violations ?? []) {
    const from = zoneOwner(violation.from_zone)
    const to = zoneOwner(violation.to_zone)
    if (from.part !== "module" || to.part === "config" || to.module === from.module) {
      continue
    }
    seen.set(JSON.stringify([from.module, to.module]), { from: from.module, to: to.module })
  }
  return [...seen.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
}

/** Reads the edges pass's JSON; exits 0 and 1 carry it, anything else is EngineFailed. */
export const decodeEdges = (result: ProcessResult): Effect.Effect<ReadonlyArray<Edge>, EngineFailed> => {
  if (result.code !== 0 && result.code !== 1) {
    return Effect.fail(failed(`fallow architecture exited ${result.code}: ${toolError(result)}`))
  }
  return decodeArchitecture(result.stdout).pipe(
    Effect.mapError((error) => failed(`unreadable fallow architecture output (exit ${result.code}): ${error.message}`)),
    Effect.map(edgesOf)
  )
}

const join = (root: string, path: string) => `${root.replace(/\/+$/, "")}/${path}`

/** The root pnpm workspace file: its packages: globs decide which package roots' tool configs are exempt. */
const WORKSPACE_FILE = "pnpm-workspace.yaml"

/**
 * Whether a narrowed run must still look at the whole project, because the change can alter the verdict on files it
 * didn't touch: standard.json (R1: a map edit can change the verdict on every import), any package.json (it decides
 * entry points and dependencies), pnpm-workspace.yaml (its packages: decide which tool configs are exempt), tsconfig.json
 * or a config it extends (a paths alias decides where an import goes), or a deleted file (it may have been the last user of an export or a file).
 */
const needsWholeProject = (ctx: EngineContext): boolean =>
  (ctx.deleted ?? []).length > 0 ||
  (ctx.files ?? []).some((file) =>
    file === MAP_FILE || file === WORKSPACE_FILE || file === "package.json" || file.endsWith("/package.json") ||
    (ctx.configs ?? []).includes(file)
  )

/**
 * The fallow engine for a map: writes .standard/fallow.json from it, with the tool configs at ctx.packageRoots exempt
 * from coverage and ctx.worktrees' folders ignored, then runs bare fallow, narrowed to changes since ctx.baseRef when that is set, unless
 * needsWholeProject. Nothing changed or deleted means fallow isn't run.
 */
export const make = (map: StandardMap): Effect.Effect<Engine, never, Process | Files> =>
  Effect.gen(function*() {
    const process = yield* Process
    const files = yield* Files
    return {
      name: ENGINE,
      run: (ctx) => {
        if (ctx.files !== undefined && ctx.files.length === 0 && (ctx.deleted ?? []).length === 0) {
          return Effect.succeed([])
        }
        const { args, bin } = command(needsWholeProject(ctx) ? undefined : ctx.baseRef)
        return files.write(join(ctx.root, CONFIG_FILE), renderConfig(toFallowConfig(map, ctx.packageRoots, ctx.worktrees))).pipe(
          Effect.andThen(process.runBin(bin, args, ctx.root)),
          Effect.mapError((error) => failed(error.message)),
          Effect.flatMap(decode)
        )
      }
    }
  })

/**
 * Every module-to-module import edge in the whole project, for unused-dependency. It runs fallow's boundaries on
 * .standard/fallow-edges.json (every allow list empty) and never narrows: an unchanged file can keep an edge in use.
 * The worktrees' folders (relative to root) are ignored, as in the main run.
 */
export const usedEdges = (
  map: StandardMap,
  root: string,
  worktrees: ReadonlyArray<string> = []
): Effect.Effect<ReadonlyArray<Edge>, EngineFailed, Process | Files> =>
  Effect.gen(function*() {
    const process = yield* Process
    const files = yield* Files
    return yield* files.write(join(root, EDGES_CONFIG_FILE), renderConfig(toEdgesConfig(map, worktrees))).pipe(
      Effect.andThen(process.runBin(edgesCommand.bin, edgesCommand.args, root)),
      Effect.mapError((error) => failed(error.message)),
      Effect.flatMap(decodeEdges)
    )
  })
