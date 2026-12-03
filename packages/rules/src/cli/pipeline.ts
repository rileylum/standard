import { Effect, Option, Schema } from "effect"
import { asNotAGitRepo, changedFiles, mergeBaseOf } from "../affected/index.ts"
import type { NotAGitRepo } from "../affected/index.ts"
import {
  apply,
  baselinable,
  read as readBaseline,
  readAt,
  save,
  slack as slackOf,
  standardVersionAt,
  write as writeBaseline,
  growth as growthAgainst,
  isNewSince
} from "../baseline/index.ts"
import { SaveRefused } from "../baseline/index.ts"
import type { Baseline, BaselineInvalid } from "../baseline/index.ts"
import { load } from "../catalog/index.ts"
import type { Catalog, CatalogInvalid, MissingCatalogEntry } from "../catalog/index.ts"
import { check as checkEdges } from "../edges/index.ts"
import { ruleId } from "../findings/index.ts"
import type {
  Engine,
  EngineContext,
  EngineFailed,
  Finding,
  Slack,
  TsconfigInvalid,
  TsconfigMissing,
  TsconfigReport,
  Unsupported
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
import { check as checkPins, read as readPins, readWorkspace } from "../pins/index.ts"
import type { PackageJsonInvalid, PackageJsonMissing } from "../pins/index.ts"
import { Files, seenFiles } from "../platform/index.ts"
import type { FileError, Git, GitFailed, Process } from "../platform/index.ts"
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
  readonly failOnBaselineGrowth: boolean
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

interface Outcome {
  /** What is left to report after the baseline, growth included, in a stable order. */
  readonly findings: ReadonlyArray<Finding>
  /** Set when --save-baseline wrote a baseline. */
  readonly saved: Option.Option<Baseline>
  /** The pairs the applied baseline allows more of than this run found (R21); none under --affected. */
  readonly slack: ReadonlyArray<Slack>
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

/** The files --affected narrows to; a merge-base git can't find is AffectedBaseMissing, with the ways to fix it. */
const affectedScope = (options: Options) =>
  changedFiles(options.root, options.base).pipe(
    Effect.catchTag("GitFailed", (error) =>
      Effect.fail(
        error.args[0] === "merge-base" ? new AffectedBaseMissing({ base: options.base, message: error.message }) : error
      ))
  )

/** Every finding of every stage, before the catalog and the baseline. */
const collect = (options: Options, deps: Deps) =>
  Effect.gen(function*() {
    const { map, source } = yield* readMap(options.root)
    // Read before any engine runs, so a missing repository or package.json stops check with its own message.
    const seen = yield* seenFiles(options.root).pipe(Effect.mapError(asNotAGitRepo(options.root)))
    const absentEntries = missingEntries(map, seen)
    if (absentEntries.length > 0) {
      return yield* new MapInvalid({ problems: absentEntries })
    }
    const packageJsons = yield* readPins(options.root)
    const workspace = yield* readWorkspace(options.root)
    const tsconfig = yield* deps.tsconfig(options.root)
    const scope = options.affected ? Option.some(yield* affectedScope(options)) : Option.none()
    const ctx: EngineContext = Option.match(scope, {
      onNone: () => ({ root: options.root }),
      onSome: ({ baseRef, deleted, files }) => ({ root: options.root, files, deleted, baseRef, configs: tsconfig.configs })
    })
    const engines = yield* deps.engines(map)
    const untyped = Option.match(tsconfig.files, { onNone: () => [], onSome: (typed) => untypedFiles(map, seen, typed, tsconfig.unchecked) })
    const stages = yield* Effect.all([
      Effect.succeed([
        ...missingModules(map, seen),
        ...unsupportedFiles(seen),
        ...moduleCycles(map),
        ...tsconfig.findings,
        ...untyped
      ]),
      Effect.forEach(engines, (engine) => engine.run(ctx), { concurrency: "unbounded" }).pipe(Effect.map((all) => all.flat())),
      checkEdges(map, source, options.root),
      Effect.succeed(checkPins(packageJsons, { typescript: deps.typescript, workspace })),
      scan(options.root),
      ignoredFiles(options.root)
    ], { concurrency: "unbounded" })
    return { findings: stages.flat(), baseRef: Option.map(scope, (affected) => affected.baseRef) }
  })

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
    const saved = yield* save(findings, {
      previous,
      scoped: options.affected,
      ...Option.match(options.rule, { onNone: () => ({}), onSome: (rule) => ({ rule }) })
    })
    return { baseline: saved, saved: Option.some(saved) }
  })

/**
 * --save-baseline --rule <id> is refused when the catalog has no such rule (a typo would quietly save nothing) or when
 * the rule can't be baselined: ts:*, standard:* and Effect rules at error severity.
 */
const refuseRule = (rule: string, catalog: Catalog, deps: Deps) =>
  Effect.gen(function*() {
    if (!catalog.entries.has(rule)) {
      return yield* new SaveRefused({
        message: `--rule ${rule}: no rule has that id. Give the id as a finding prints it (e.g. oxlint:eslint/max-lines); ` +
          "each rule's doc and the package's CHANGELOG.md list the ids."
      })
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

/** standard:baseline-growth against the base ref: the merge-base of HEAD and options.base. */
const growthOf = (options: Options, deps: Deps, input: GrowthInput) =>
  Effect.gen(function*() {
    const baseRef = Option.isSome(input.knownBaseRef)
      ? input.knownBaseRef.value
      : yield* mergeBaseOf(options.root, options.base).pipe(
        Effect.mapError((error) => new GrowthBaseMissing({ base: options.base, message: error.message }))
      )
    const atBase = yield* readAt(options.root, baseRef)
    const baseVersion = yield* standardVersionAt(options.root, baseRef, deps.version)
    return growthAgainst(input.baseline, atBase, isNewSince(input.catalog.entries, baseVersion))
  })

/**
 * check, in §5's order: map, affected, the engines with edges, pins and suppressions, then the catalog, the baseline
 * and the growth check. Under --save-baseline the new baseline is applied and checked for growth, and written only
 * when every stage has run. Any stage that can't run fails the whole run, and writes no baseline.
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
      yield* refuseRule(options.rule.value, catalog, deps)
    }
    const { baseRef, findings } = yield* collect(options, deps)
    const enriched = yield* catalog.enrich(findings)
    const { baseline, saved } = yield* currentBaseline(options, enriched)
    const left = apply(enriched, baseline)
    const growth = options.failOnBaselineGrowth
      ? yield* catalog.enrich(yield* growthOf(options, deps, { catalog, baseline, knownBaseRef: baseRef }))
      : []
    // Written last: a run that stops (no merge-base for the growth check, say) leaves the baseline as it was.
    if (Option.isSome(saved)) {
      yield* writeBaseline(options.root, saved.value)
    }
    // A scoped run finds nothing in the files it skips, so only a whole run can tell slack from skipped files.
    const slack = options.affected ? [] : slackOf(enriched, baseline)
    return { findings: sorted([...left, ...growth]), saved, slack }
  })
