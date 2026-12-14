import { Effect, Option, Schema } from "effect"
import type { Result } from "effect"
import { asNotAGitRepo, changedFiles, mergeBaseOf } from "../affected/index.ts"
import type { NotAGitRepo } from "../affected/index.ts"
import {
  apply,
  baselinable,
  empty,
  read as readBaseline,
  readAt,
  save,
  slack as slackOf,
  standardVersionAt,
  unexplained,
  write as writeBaseline,
  growth as growthAgainst,
  isNewSince,
  noneNew
} from "../baseline/index.ts"
import { SaveRefused } from "../baseline/index.ts"
import type { AdrMissing, AdrRequired, Baseline, BaselineInvalid } from "../baseline/index.ts"
import { load } from "../catalog/index.ts"
import type { Catalog, CatalogInvalid, MissingCatalogEntry } from "../catalog/index.ts"
import { check as checkEdges } from "../edges/index.ts"
import { complexityList, ruleId, UNKNOWN_RULE_FIX, Unsupported } from "../findings/index.ts"
import type {
  ComplexityList,
  ComplexityReading,
  Engine,
  EngineContext,
  EngineFailed,
  Finding,
  Slack,
  TsconfigInvalid,
  TsconfigMissing,
  TsconfigReport
} from "../findings/index.ts"
import {
  decode as decodeMap,
  MAP_FILE,
  MapInvalid,
  MapMissing,
  missingEntries,
  missingModules,
  moduleCycles,
  untypedFiles
} from "../map/index.ts"
import type { StandardMap } from "../map/index.ts"
import { check as checkPins, read as readPins, readWorkspace, workspaceFile } from "../pins/index.ts"
import type { PackageJsonInvalid, PackageJsonMissing, WorkspaceFile } from "../pins/index.ts"
import type { Workspace } from "../spec/index.ts"
import { Files, inFolders, seenFiles, worktreeLayout } from "../platform/index.ts"
import type { FileError, Git, GitFailed, Process, TrackedWorktree } from "../platform/index.ts"
import { ignoredFiles, scan, unsupportedFiles } from "../suppressions/index.ts"

/** What one run of check is asked to do, after flags and defaults are resolved. */
export interface Options {
  /** The consumer root, absolute. */
  readonly root: string
  readonly affected: boolean
  /** The branch --affected and the growth check measure from. */
  readonly base: string
  readonly saveBaseline: boolean
  /** With saveBaseline: replace only this rule's counts. */
  readonly rule: Option.Option<string>
  /** With rule: the ADR that explains it, relative to the root. */
  readonly adr: Option.Option<string>
  readonly failOnBaselineGrowth: boolean
  /** Also read every function's complexity, as advice: it never changes the findings, the baseline or the exit code. */
  readonly complexity: boolean
}

/** What the composition root hands the pipeline: the engines and the facts about this package. */
export interface Deps {
  /** The four engines for a map; fallow's needs the map to write its config. */
  readonly engines: (map: StandardMap) => Effect.Effect<ReadonlyArray<Engine>, never, Process | Files>
  /**
   * The project's tsconfig.json against the package's base: standard:tsconfig-drift findings, the files tsc takes as
   * the project's own and the configs it extends; or a failure (exit 2) for a config check can't type-check the
   * project through: a solution-style one, none, or one tsc reports errors in. It runs before the engines.
   */
  readonly tsconfig: (
    root: string
  ) => Effect.Effect<TsconfigReport, EngineFailed | Unsupported | TsconfigMissing | TsconfigInvalid, Process | Files>
  /**
   * Every function's complexity in the whole project, in any order; run only with the complexity option, and only after
   * the engines, since it writes the config file fallow's engine writes.
   */
  readonly complexity: (
    map: StandardMap,
    root: string,
    packageRoots: ReadonlyArray<string>,
    worktrees: ReadonlyArray<string>
  ) => Effect.Effect<ComplexityReading, EngineFailed, Process | Files>
  /** This package's docs folder, which the catalog reads. */
  readonly docsDir: string
  /** How doc and ADR paths are shown to the consumer. */
  readonly displayDir: string
  /** This package's version: the standard installed now. */
  readonly version: string
  /** The TypeScript version this package pins, which the consumer must declare exactly. */
  readonly typescript: string
  /** Each effect:<rule>'s severity under tsconfig/base.json; Effect rules at error can't be baselined. Read only for --rule. */
  readonly effectSeverities: Effect.Effect<ReadonlyMap<string, string>, FileError, Files>
}

export interface Outcome {
  /** What is left to report after the baseline, growth included, in a stable order. */
  readonly findings: ReadonlyArray<Finding>
  /** Set when --save-baseline wrote a baseline. */
  readonly saved: Option.Option<Baseline>
  /** The pairs the applied baseline allows more of than this run found (R21); none under --affected. */
  readonly slack: ReadonlyArray<Slack>
  /**
   * With the complexity option: the functions, worst first, with how many the two engines didn't match or why oxlint's
   * numbers are missing (under --affected, for the changed files only); or why there is no list. Neither reason is a
   * failure of the run.
   */
  readonly complexity: Option.Option<Result.Result<ComplexityList, EngineFailed>>
}

/** The growth check has no merge-base to compare with: usually a shallow checkout or a base branch it doesn't have. */
export class GrowthBaseMissing extends Schema.TaggedError<GrowthBaseMissing>()("GrowthBaseMissing", {
  base: Schema.String,
  message: Schema.String
}) {}

/** --affected has no merge-base to diff against: usually a shallow checkout or a base branch it doesn't have. */
export class AffectedBaseMissing extends Schema.TaggedError<AffectedBaseMissing>()("AffectedBaseMissing", {
  base: Schema.String,
  message: Schema.String
}) {}

/** Every failure that stops the pipeline from giving a verdict: check exits 2 on each. */
export type PipelineFailure =
  | MapMissing
  | MapInvalid
  | NotAGitRepo
  | GitFailed
  | FileError
  | EngineFailed
  | PackageJsonInvalid
  | PackageJsonMissing
  | CatalogInvalid
  | MissingCatalogEntry
  | BaselineInvalid
  | SaveRefused
  | AdrRequired
  | AdrMissing
  | GrowthBaseMissing
  | AffectedBaseMissing
  | Unsupported
  | TsconfigMissing
  | TsconfigInvalid

const compare = (a: Finding, b: Finding): number =>
  a.file.localeCompare(b.file) ||
  (a.line ?? 0) - (b.line ?? 0) ||
  (a.col ?? 0) - (b.col ?? 0) ||
  ruleId(a).localeCompare(ruleId(b))

const sorted = (findings: ReadonlyArray<Finding>): ReadonlyArray<Finding> => [...findings].sort(compare)

const join = (root: string, path: string) => `${root.replace(/\/+$/, "")}/${path}`

/** standard.json, decoded, with its text (edges places findings by it). */
const readMap = (root: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    if (!(yield* files.exists(join(root, MAP_FILE)))) {
      return yield* new MapMissing({ root })
    }
    const source = yield* files.read(join(root, MAP_FILE))
    return { map: yield* decodeMap(source), source }
  })

/**
 * A glob with its {a,b} groups expanded, innermost first (apps/{web,mobile} → apps/web, apps/mobile), or undefined when
 * a brace is unbalanced or a group has no comma: syntax the matcher doesn't support.
 */
const expandBraces = (glob: string): ReadonlyArray<string> | undefined => {
  const group = /\{([^{}]*)\}/u.exec(glob)
  if (group === null) {
    return /[{}]/u.test(glob) ? undefined : [glob]
  }
  const options = (group[1] ?? "").split(",")
  if (options.length < 2) {
    return undefined
  }
  const before = glob.slice(0, group.index)
  const after = glob.slice(group.index + group[0].length)
  const expanded = options.map((option) => expandBraces(`${before}${option}${after}`))
  return expanded.some((each) => each === undefined) ? undefined : expanded.flatMap((each) => each ?? [])
}

/**
 * Glob syntax the matcher reads: *, ? and ** (and {a,b}, expanded before this). Classes ([ab]), extglobs (@(a|b)),
 * escapes and a ! that isn't the leading exclusion are not, and pnpm would read them differently.
 */
const SUPPORTED_GLOB = /^[^[\]()|\\!{}]*$/u

/** One glob segment as a RegExp: * and ? match within the segment, never across a /. */
const segmentPattern = (segment: string): RegExp =>
  new RegExp(`^${segment.replaceAll(/[.+^$]/gu, String.raw`\$&`).replaceAll("*", ".*").replaceAll("?", ".")}$`, "u")

/** Whether a folder's segments match a pnpm packages glob's: ** matches any number of segments, none included. */
const matchesGlob = (glob: ReadonlyArray<string>, folder: ReadonlyArray<string>): boolean => {
  const [head, ...rest] = glob
  if (head === undefined) {
    return folder.length === 0
  }
  if (head === "**") {
    return Array.from({ length: folder.length + 1 }, (_, skip) => skip).some((skip) => matchesGlob(rest, folder.slice(skip)))
  }
  const [first, ...others] = folder
  return first !== undefined && segmentPattern(head).test(first) && matchesGlob(rest, others)
}

const globSegments = (glob: string): ReadonlyArray<string> =>
  glob.replace(/^\.\//u, "").replace(/\/+$/u, "").split("/")

/** Whether a folder matches the glob, given as globSegments. */
const matches = (folder: string) => (glob: ReadonlyArray<string>): boolean => matchesGlob(glob, folder.split("/"))

type Glob = Workspace["packages"][number]

/** A packages: glob as the matcher reads it, or undefined for syntax it doesn't support. */
interface Parsed {
  readonly negated: boolean
  readonly expanded: ReadonlyArray<string>
}

const parseGlob = ({ glob }: Glob): Parsed | undefined => {
  const negated = glob.startsWith("!")
  const expanded = expandBraces(negated ? glob.slice(1) : glob)
  return expanded?.every((each) => SUPPORTED_GLOB.test(each)) === true ? { negated, expanded } : undefined
}

/**
 * standard:unreadable-workspace as a warning, at a packages: glob the matcher doesn't support: pnpm reads the file, so
 * check doesn't fail on it, but no package root is exempt.
 */
const unsupportedGlob = (file: string, { glob, line }: Glob): Finding => ({
  engine: "standard",
  rule: "unreadable-workspace",
  file,
  line,
  severity: "warning",
  message: `check can't match this packages: glob (it reads *, ?, **, {a,b} and a leading !), so it exempts no package ` +
    `root's *.config.* files: ${glob}`,
  fix: "Write the glob with *, ?, **, {a,b} and a leading ! only, or leave the configs reported as unmapped."
})

/** The package roots and the findings for the globs check can't match. */
interface PackageRoots {
  readonly roots: ReadonlyArray<string>
  readonly findings: ReadonlyArray<Finding>
}

/**
 * The workspace packages' folders, relative to the root: each folder in git's file list that holds a package.json and
 * matches one of pnpm-workspace.yaml's packages: globs (as spec's reader reads them) and none of its ! exclusions,
 * {a,b} groups expanded. The root itself is left out (its tool configs are exempt anyway), and so is anything under
 * node_modules. A glob with syntax the matcher doesn't read gives no roots at all, since guessing could exempt a folder
 * pnpm doesn't treat as a package, and is named as a warning at its line. A packages: value check can't read is
 * reported by pins, and gives no globs here.
 */
const packageRootsOf = (file: WorkspaceFile | undefined, seen: ReadonlyArray<string>): PackageRoots => {
  const globs = file === undefined ? [] : file.read.packages
  const unsupported = globs.filter((glob) => parseGlob(glob) === undefined)
  if (file === undefined || unsupported.length > 0) {
    return { roots: [], findings: file === undefined ? [] : unsupported.map((glob) => unsupportedGlob(file.file, glob)) }
  }
  const parsed = globs.flatMap((glob) => parseGlob(glob) ?? [])
  const include = parsed.filter((glob) => !glob.negated).flatMap((glob) => glob.expanded.map(globSegments))
  const exclude = parsed.filter((glob) => glob.negated).flatMap((glob) => glob.expanded.map(globSegments))
  const folders = seen.flatMap((path) =>
    path.endsWith("/package.json") && !path.split("/").includes("node_modules")
      ? [path.slice(0, -"/package.json".length)]
      : []
  )
  const roots = [...new Set(folders)]
    .filter((folder) => include.some(matches(folder)) && !exclude.some(matches(folder)))
    .sort()
  return { roots, findings: [] }
}

/**
 * The files --affected narrows to, those in a worktree's folder left out as the engines leave them out; a merge-base
 * git can't find is AffectedBaseMissing, with the ways to fix it.
 */
const affectedScope = (options: Options, worktrees: ReadonlyArray<string>) => {
  const inWorktree = inFolders(worktrees)
  const outside = (path: string) => !inWorktree(path)
  return changedFiles(options.root, options.base).pipe(
    Effect.map((affected) => ({ ...affected, files: affected.files.filter(outside), deleted: affected.deleted.filter(outside) })),
    Effect.catchTag("GitFailed", (error) =>
      Effect.fail(
        error.args[0] === "merge-base" ? new AffectedBaseMissing({ base: options.base, message: error.message }) : error
      ))
  )
}

/**
 * Why check stops on folders registered as worktrees that hold a path the project tracks (design R1, R3): leaving them
 * out would hide the project's files from every engine, and checking them as the project's would check a checkout
 * that git says is another one. Either way the person decides what the folder is.
 */
const trackedWorktrees = (held: ReadonlyArray<TrackedWorktree>): Unsupported =>
  new Unsupported({
    message: held.map(({ folder, path }) =>
      `${folder}/ is registered as a linked git worktree, but the project tracks ${path} in it, so check can't tell ` +
      `whether its files are the project's. If the folder is the project's, delete ${folder}/.git and run git worktree ` +
      `prune; if it is another checkout, take it out of git's index (git rm -r --cached ${folder}) or move it out of the ` +
      `project (git worktree move).`
    ).join("\n")
  })

/** Every finding of every stage, before the catalog and the baseline, with the map and the context the engines ran on. */
const collect = (options: Options, deps: Deps) =>
  Effect.gen(function*() {
    const { map, source } = yield* readMap(options.root)
    // Read before any engine runs, so a missing repository or package.json stops check with its own message.
    const seen = yield* seenFiles(options.root).pipe(Effect.mapError(asNotAGitRepo(options.root)))
    // Other checkouts of the project, which seen already leaves out; the engines and the edges run leave them out too.
    const { holdingTracked, worktrees } = yield* worktreeLayout(options.root).pipe(Effect.mapError(asNotAGitRepo(options.root)))
    if (holdingTracked.length > 0) {
      return yield* trackedWorktrees(holdingTracked)
    }
    const absentEntries = missingEntries(map, seen)
    if (absentEntries.length > 0) {
      return yield* new MapInvalid({ problems: absentEntries })
    }
    const packageJsons = yield* readPins(options.root)
    const written = yield* readWorkspace(options.root)
    const tsconfig = yield* deps.tsconfig(options.root)
    const scope = options.affected ? Option.some(yield* affectedScope(options, worktrees)) : Option.none()
    // The run's one parse of the root's pnpm-workspace.yaml, for the package roots and the pins; a run that stops above never
    // pays for it.
    const workspace = written === undefined ? undefined : workspaceFile(written.file, written.text)
    // Left out when there are none, as with every other optional field of the context.
    const { findings: globFindings, roots } = packageRootsOf(workspace, seen)
    const packageRoots = roots.length === 0 ? {} : { packageRoots: roots }
    const others = worktrees.length === 0 ? {} : { worktrees }
    const ctx: EngineContext = Option.match(scope, {
      onNone: () => ({ root: options.root, ...packageRoots, ...others }),
      onSome: ({ baseRef, deleted, files }) => ({
        root: options.root,
        files,
        deleted,
        baseRef,
        configs: tsconfig.configs,
        ...packageRoots,
        ...others
      })
    })
    const engines = yield* deps.engines(map)
    const untyped = Option.match(tsconfig.files, { onNone: () => [], onSome: (typed) => untypedFiles(map, seen, typed, tsconfig.unchecked) })
    const stages = yield* Effect.all([
      Effect.succeed([
        ...missingModules(map, seen),
        ...unsupportedFiles(seen),
        ...moduleCycles(map),
        ...tsconfig.findings,
        ...untyped,
        ...globFindings
      ]),
      Effect.forEach(engines, (engine) => engine.run(ctx), { concurrency: "unbounded" }).pipe(Effect.map((all) => all.flat())),
      checkEdges(map, source, options.root, worktrees),
      Effect.succeed(checkPins(packageJsons, { typescript: deps.typescript, workspace })),
      scan(options.root),
      ignoredFiles(options.root)
    ], { concurrency: "unbounded" })
    return { findings: stages.flat(), baseRef: Option.map(scope, (affected) => affected.baseRef), map, ctx }
  })

/** What a project without functions gives. */
const NO_FUNCTIONS: ComplexityReading = { functions: [], oxlintOnly: [] }

/**
 * The list the complexity option asks for, or none without it. It is advice, so a reading that fails is part of the
 * outcome and never stops the run. No changed files have no functions, so nothing is read.
 */
const complexityOf = (
  options: Options,
  deps: Deps,
  map: StandardMap,
  ctx: EngineContext
): Effect.Effect<Outcome["complexity"], never, Process | Files> => {
  if (!options.complexity) {
    return Effect.succeed(Option.none())
  }
  const reading = ctx.files?.length === 0
    ? Effect.succeed(NO_FUNCTIONS)
    : deps.complexity(map, ctx.root, ctx.packageRoots ?? [], ctx.worktrees ?? [])
  return reading.pipe(
    Effect.map((project) => complexityList(project, ctx.files)),
    Effect.result,
    Effect.map(Option.some)
  )
}

/**
 * The baseline the run applies: the one --save-baseline would write, else the file in the tree. Nothing is written
 * here: the pipeline writes the saved baseline only once every later stage has run.
 */
const currentBaseline = (options: Options, findings: ReadonlyArray<Finding>) =>
  Effect.gen(function*() {
    const previous = yield* readBaseline(options.root)
    if (!options.saveBaseline) {
      return { baseline: previous, saved: Option.none<Baseline>() }
    }
    const saved = yield* save(findings, { ...saveOptions(options), previous })
    return { baseline: saved, saved: Option.some(saved) }
  })

/** What save needs from the options besides the findings and the previous baseline. */
const saveOptions = (options: Options) => ({
  root: options.root,
  scoped: options.affected,
  ...Option.match(options.rule, { onNone: () => ({}), onSome: (rule) => ({ rule }) }),
  ...Option.match(options.adr, { onNone: () => ({}), onSome: (adr) => ({ adr }) })
})

/** Whether a recorded ADR path stays inside the root: relative, with no .. segment. */
const inside = (adr: string): boolean => !adr.startsWith("/") && !adr.split("/").includes("..")

/**
 * standard:baseline-unexplained for the applied baseline: an ADR path counts only when it names a file (not a folder)
 * inside the root, as save and Stop require. It knows the rules --save-baseline --rule accepts, those in the catalog.
 */
const unexplainedOf = (root: string, baseline: Baseline, catalog: Catalog) =>
  Effect.gen(function*() {
    const files = yield* Files
    const recorded = [...new Set(Object.values(baseline.adrs ?? {}))]
    const found = yield* Effect.filter(recorded, (adr) => inside(adr) ? files.isFile(`${root}/${adr}`) : Effect.succeed(false))
    return unexplained(baseline, (adr) => found.includes(adr), (rule) => catalog.entries.has(rule))
  })

/** The release that removed a rule, where the refusal below can name it. */
const REMOVED_IN: ReadonlyMap<string, string> = new Map([["fallow:high-cyclomatic-complexity", "0.6.0"]])

/**
 * What --save-baseline --rule says of an id the catalog doesn't have: what to do about the rule when the baseline counts
 * it, and that no rule has the id when it doesn't, or when the baseline can't be read.
 */
const unknownRuleMessage = (rule: string, root: string) =>
  Effect.gen(function*() {
    const { counts } = yield* readBaseline(root).pipe(Effect.orElseSucceed(() => empty))
    if (!Object.hasOwn(counts, rule)) {
      return `--rule ${rule}: no rule has that id. Give the id as a finding prints it (e.g. oxlint:eslint/max-lines); ` +
        "each rule's doc and the package's CHANGELOG.md list the ids."
    }
    const release = REMOVED_IN.get(rule)
    const removed = release === undefined ? "" : ` (it was removed in ${release})`
    return `--rule ${rule}: the rule isn't in this version of the standard${removed}, so there is nothing to save. ${UNKNOWN_RULE_FIX}`
  })

/**
 * --save-baseline --rule <id> is refused when the catalog has no such rule (a typo would quietly save nothing) or when
 * the rule can't be baselined: ts:*, standard:* and Effect rules at error severity.
 */
const refuseRule = (rule: string, root: string, catalog: Catalog, deps: Deps) =>
  Effect.gen(function*() {
    if (!catalog.entries.has(rule)) {
      return yield* new SaveRefused({ message: yield* unknownRuleMessage(rule, root) })
    }
    const engine = rule.slice(0, rule.indexOf(":"))
    const severity = engine === "effect" && (yield* deps.effectSeverities).get(rule) === "error" ? "error" : "warning"
    if (!baselinable({ engine, severity })) {
      return yield* new SaveRefused({
        message: `--rule ${rule}: this rule can't be baselined. TypeScript errors, Effect errors and the standard's own ` +
          "rules (standard:*) have to be fixed; its doc says how."
      })
    }
  })

interface GrowthInput {
  readonly catalog: Catalog
  readonly baseline: Baseline
  /** The merge-base --affected already found; otherwise the growth check finds it. */
  readonly knownBaseRef: Option.Option<string>
}

/**
 * standard:baseline-growth against the base ref: the merge-base of HEAD and options.base. When the base's
 * pnpm-workspace.yaml can't be read, or its overrides or declarations don't say which standard pnpm installs, the
 * version there isn't known, so the installed one stands in: no rule counts as new, and a warning says so.
 */
const growthOf = (options: Options, deps: Deps, input: GrowthInput) =>
  Effect.gen(function*() {
    const baseRef = Option.isSome(input.knownBaseRef)
      ? input.knownBaseRef.value
      : yield* mergeBaseOf(options.root, options.base).pipe(
        Effect.mapError((error) => new GrowthBaseMissing({ base: options.base, message: error.message }))
      )
    const atBase = yield* readAt(options.root, baseRef)
    const growthSince = (baseVersion: Option.Option<string>) =>
      growthAgainst(input.baseline, atBase, isNewSince(input.catalog.entries, baseVersion))
    return yield* standardVersionAt(options.root, baseRef, deps.version).pipe(
      Effect.map(growthSince),
      Effect.catchTag(["BaseWorkspaceUnreadable", "BaseVersionUnknown"], (error) =>
        Effect.succeed([...growthSince(Option.some(deps.version)), noneNew(error)]))
    )
  })

/**
 * check, in §5's order: map, affected, the engines with edges, pins and suppressions, then the catalog, the baseline
 * and the growth check. With the complexity option, its reading runs right after the engines. Under --save-baseline the
 * new baseline is applied and checked for growth, and written only when every stage has run. Any stage that can't run
 * fails the whole run, and writes no baseline; the complexity reading isn't one of them.
 */
export const pipeline = (
  options: Options,
  deps: Deps
): Effect.Effect<Outcome, PipelineFailure, Process | Files | Git> =>
  Effect.gen(function*() {
    // Refused before any engine runs: scoped findings would erase the counts of every unchecked file.
    if (options.saveBaseline && options.affected) {
      yield* save([], { scoped: true })
    }
    const catalog = yield* load(deps.docsDir, { displayDir: deps.displayDir })
    if (options.saveBaseline && Option.isSome(options.rule)) {
      yield* refuseRule(options.rule.value, options.root, catalog, deps)
      // The ADR too: a missing --adr, or one that names no file, stops the run before any engine does.
      yield* save([], { ...saveOptions(options), previous: empty })
    }
    const { baseRef, ctx, findings, map } = yield* collect(options, deps)
    const complexity = yield* complexityOf(options, deps, map, ctx)
    const enriched = yield* catalog.enrich(findings)
    const { baseline, saved } = yield* currentBaseline(options, enriched)
    const left = apply(enriched, baseline)
    const explained = yield* catalog.enrich(yield* unexplainedOf(options.root, baseline, catalog))
    const growth = options.failOnBaselineGrowth
      ? yield* catalog.enrich(yield* growthOf(options, deps, { catalog, baseline, knownBaseRef: baseRef }))
      : []
    // Written last: a run that stops (no merge-base for the growth check, say) leaves the baseline as it was.
    if (Option.isSome(saved)) {
      yield* writeBaseline(options.root, saved.value)
    }
    // A scoped run finds nothing in the files it skips, so only a whole run can tell slack from skipped files.
    const slack = options.affected ? [] : slackOf(enriched, baseline, (rule) => catalog.entries.has(rule))
    return { findings: sorted([...left, ...explained, ...growth]), saved, slack, complexity }
  })
