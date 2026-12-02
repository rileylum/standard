import { Effect, Option, Schema } from "effect"
import { changedFiles } from "../affected/index.ts"
import type { NotAGitRepo } from "../affected/index.ts"
import {
  apply,
  read as readBaseline,
  readAt,
  save,
  standardVersionAt,
  write as writeBaseline,
  growth as growthAgainst,
  isNewSince
} from "../baseline/index.ts"
import type { Baseline, BaselineInvalid, SaveRefused } from "../baseline/index.ts"
import { load } from "../catalog/index.ts"
import type { Catalog, CatalogInvalid, MissingCatalogEntry } from "../catalog/index.ts"
import { check as checkEdges } from "../edges/index.ts"
import { ruleId } from "../findings/index.ts"
import type { Engine, EngineContext, EngineFailed, Finding } from "../findings/index.ts"
import { decode as decodeMap, MAP_FILE, MapMissing, missingModules, moduleCycles } from "../map/index.ts"
import type { MapInvalid, StandardMap } from "../map/index.ts"
import { check as checkPins, read as readPins } from "../pins/index.ts"
import type { PackageJsonInvalid } from "../pins/index.ts"
import { Files, Git, seenFiles } from "../platform/index.ts"
import type { FileError, GitFailed, Process } from "../platform/index.ts"
import { scan, unsupportedFiles } from "../suppressions/index.ts"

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
  /** This package's docs folder, which the catalog reads. */
  readonly docsDir: string
  /** How doc and ADR paths are shown to the consumer. */
  readonly displayDir: string
  /** This package's version: the standard installed now. */
  readonly version: string
  /** The TypeScript version this package pins, which the consumer must declare exactly. */
  readonly typescript: string
}

interface Outcome {
  /** What is left to report after the baseline, growth included, in a stable order. */
  readonly findings: ReadonlyArray<Finding>
  /** Set when --save-baseline wrote a baseline. */
  readonly saved: Option.Option<Baseline>
}

/** The growth check has no merge-base to compare with: usually a shallow checkout or a base branch it doesn't have. */
export class GrowthBaseMissing extends Schema.TaggedError<GrowthBaseMissing>()("GrowthBaseMissing", {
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
  | CatalogInvalid
  | MissingCatalogEntry
  | BaselineInvalid
  | SaveRefused
  | GrowthBaseMissing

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

/** Every finding of every stage, before the catalog and the baseline. */
const collect = (options: Options, deps: Deps) =>
  Effect.gen(function*() {
    const { map, source } = yield* readMap(options.root)
    const scope = options.affected ? Option.some(yield* changedFiles(options.root, options.base)) : Option.none()
    const ctx: EngineContext = Option.match(scope, {
      onNone: () => ({ root: options.root }),
      onSome: ({ baseRef, files }) => ({ root: options.root, files, baseRef })
    })
    const engines = yield* deps.engines(map)
    const stages = yield* Effect.all([
      seenFiles(options.root).pipe(Effect.map((files) => [...missingModules(map, files), ...unsupportedFiles(files)])),
      Effect.succeed(moduleCycles(map)),
      Effect.forEach(engines, (engine) => engine.run(ctx), { concurrency: "unbounded" }).pipe(Effect.map((all) => all.flat())),
      checkEdges(map, source, options.root),
      readPins(options.root).pipe(Effect.map((pkgs) => checkPins(pkgs, { typescript: deps.typescript }))),
      scan(options.root)
    ], { concurrency: "unbounded" })
    return { findings: stages.flat(), baseRef: Option.map(scope, (affected) => affected.baseRef) }
  })

/** The baseline the run applies: the saved one under --save-baseline, else the file in the tree. */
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
    yield* writeBaseline(options.root, saved)
    return { baseline: saved, saved: Option.some(saved) }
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
      : yield* (yield* Git).mergeBase(options.root, options.base).pipe(
        Effect.mapError((error) => new GrowthBaseMissing({ base: options.base, message: error.message }))
      )
    const atBase = yield* readAt(options.root, baseRef)
    const baseVersion = yield* standardVersionAt(options.root, baseRef, deps.version)
    return growthAgainst(input.baseline, atBase, isNewSince(input.catalog.entries, baseVersion))
  })

/**
 * check, in §5's order: map, affected, the engines with edges, pins and suppressions, then the catalog, the baseline
 * (saved first under --save-baseline) and the growth check. Any stage that can't run fails the whole run.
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
    const { baseRef, findings } = yield* collect(options, deps)
    const catalog = yield* load(deps.docsDir, { displayDir: deps.displayDir })
    const enriched = yield* catalog.enrich(findings)
    const { baseline, saved } = yield* currentBaseline(options, enriched)
    const left = apply(enriched, baseline)
    const growth = options.failOnBaselineGrowth
      ? yield* catalog.enrich(yield* growthOf(options, deps, { catalog, baseline, knownBaseRef: baseRef }))
      : []
    return { findings: sorted([...left, ...growth]), saved }
  })
