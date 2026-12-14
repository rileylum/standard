import { isAbsolute, relative, resolve } from "node:path"
import { Effect, Option, Predicate, Schema } from "effect"
import { ruleId, UNKNOWN_RULE_FIX } from "../findings/index.ts"
import type { Finding, Slack } from "../findings/index.ts"
import { Files, Git } from "../platform/index.ts"
import type { FileError, GitFailed } from "../platform/index.ts"
import { declarationsOf, describeOverride, effectiveOverrides, Installed, installed, parse as parseSpec } from "../spec/index.ts"
import { peerOverrides, splitUnsure, workspace } from "../spec/index.ts"
import type { Declaration, Workspace } from "../spec/index.ts"

/** Where a consumer's baseline lives, relative to its root. */
export const BASELINE_FILE = ".standard/baseline.json"

const PACKAGE = "@standard/rules"

const Count = Schema.Int.check(Schema.isGreaterThan(0))

/** rule id → file (relative to the root) → how many findings of that rule the file may keep. */
const Counts = Schema.Record(Schema.String, Schema.Record(Schema.String, Count))
type Counts = typeof Counts.Type

/** rule id → the ADR (a path relative to the root) that explains why the rule's counts are tolerated. */
const Adrs = Schema.Record(Schema.String, Schema.String)
type Adrs = typeof Adrs.Type

/** The baseline file: `{ version: 1, counts, adrs? }`. */
const Baseline = Schema.Struct({
  version: Schema.Literal(1),
  counts: Counts,
  adrs: Schema.optionalKey(Adrs)
})
export type Baseline = typeof Baseline.Type

export const empty: Baseline = { version: 1, counts: {} }

export class BaselineInvalid extends Schema.TaggedError<BaselineInvalid>()("BaselineInvalid", {
  file: Schema.String,
  message: Schema.String
}) {}

/** A save under --affected: scoped findings would erase the counts of every file that wasn't checked. */
export class SaveRefused extends Schema.TaggedError<SaveRefused>()("SaveRefused", {
  message: Schema.String
}) {}

/** --save-baseline --rule without --adr: an exception has to name the ADR that explains it. */
export class AdrRequired extends Schema.TaggedError<AdrRequired>()("AdrRequired", {
  rule: Schema.String,
  message: Schema.String
}) {}

/** --adr names no file, or one outside the project root. */
export class AdrMissing extends Schema.TaggedError<AdrMissing>()("AdrMissing", {
  adr: Schema.String,
  message: Schema.String
}) {}

/**
 * The base ref's pnpm-workspace.yaml can't be read, at this line of it. Its overrides may set the standard's version
 * there, so that version isn't known.
 */
export class BaseWorkspaceUnreadable extends Schema.TaggedError<BaseWorkspaceUnreadable>()("BaseWorkspaceUnreadable", {
  line: Schema.Int,
  reason: Schema.String
}) {}

/**
 * The base ref's package.json and overrides don't say which version of the standard pnpm installs there. applying holds
 * what the reason is about: overrides as `<where> "<key>": "<value>"`, or for declarations, `<field> "<spec>"`, then any
 * override that may install the peerDependencies one. For selector, parent holds the overrides whose parent range check
 * can't match against the root's version, and applying those whose selector it can't match against the declared spec.
 */
export class BaseVersionUnknown extends Schema.TaggedError<BaseVersionUnknown>()("BaseVersionUnknown", {
  reason: Schema.Literals(["several", "selector", "reference", "removed", "declarations"]),
  declared: Schema.String,
  applying: Schema.Array(Schema.String),
  parent: Schema.optionalKey(Schema.Struct({ name: Schema.String, version: Schema.String, applying: Schema.Array(Schema.String) }))
}) {}

/**
 * Whether a finding may be baselined. TypeScript errors, Effect errors and the standard's own rules never are:
 * they have to be fixed.
 */
export const baselinable = (finding: Pick<Finding, "engine" | "severity">): boolean =>
  finding.engine !== "ts" && finding.engine !== "standard" && !(finding.engine === "effect" && finding.severity === "error")

const countOf = (counts: Counts, rule: string, file: string): number => counts[rule]?.[file] ?? 0

const pairKey = (finding: Finding): string => JSON.stringify([ruleId(finding), finding.file])

/**
 * The findings the baseline doesn't cover. Counted per (rule, file): a pair at or below its baselined count is
 * dropped whole; a pair above it is reported whole, since a count can't tell which finding is the new one.
 * Findings that can't be baselined are always reported.
 */
export const apply = (findings: ReadonlyArray<Finding>, baseline: Baseline): ReadonlyArray<Finding> => {
  const perPair = new Map<string, number>()
  for (const finding of findings) {
    if (baselinable(finding)) {
      perPair.set(pairKey(finding), (perPair.get(pairKey(finding)) ?? 0) + 1)
    }
  }
  return findings.filter((finding) =>
    !baselinable(finding) ||
    (perPair.get(pairKey(finding)) ?? 0) > countOf(baseline.counts, ruleId(finding), finding.file)
  )
}

const sorted = <A>(record: Readonly<Record<string, A>>): Record<string, A> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

const tally = (findings: ReadonlyArray<Finding>): Counts => {
  const counts: Record<string, Record<string, number>> = {}
  for (const finding of findings) {
    if (!baselinable(finding)) {
      continue
    }
    const byFile = (counts[ruleId(finding)] ??= {})
    byFile[finding.file] = (byFile[finding.file] ?? 0) + 1
  }
  return counts
}

/**
 * The pairs the baseline allows more of than the findings have (R21), by file then rule: each could be tightened by
 * saving the baseline again, unless the catalog doesn't have its rule (isKnown), which the pair then says. Only a run
 * over the whole project can tell: a scoped run finds nothing in the files it skips.
 */
export const slack = (findings: ReadonlyArray<Finding>, baseline: Baseline, isKnown: Has = () => true): ReadonlyArray<Slack> => {
  const found = tally(findings)
  return Object.entries(baseline.counts)
    .flatMap(([rule, byFile]) =>
      Object.entries(byFile).flatMap(([file, allowed]): ReadonlyArray<Slack> => {
        const pair = { rule, file, allowed, found: countOf(found, rule, file) }
        return pair.found >= allowed ? [] : [isKnown(rule) ? pair : { ...pair, unknownRule: true }]
      })
    )
    .sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule))
}

const normalise = (counts: Counts): Counts =>
  sorted(
    Object.fromEntries(
      Object.entries(counts)
        .map(([rule, byFile]) => [rule, sorted(Object.fromEntries(Object.entries(byFile).filter(([, n]) => n > 0)))] as const)
        .filter(([, byFile]) => Object.keys(byFile).length > 0)
    )
  )

/** Each ADR kept only for a rule that still has counts, sorted; none at all is left out. */
const normaliseAdrs = (counts: Counts, adrs: Adrs | undefined): Adrs | undefined => {
  const kept = sorted(Object.fromEntries(Object.entries(adrs ?? {}).filter(([rule]) => counts[rule] !== undefined)))
  return Object.keys(kept).length === 0 ? undefined : kept
}

/** The baseline in its stored shape: zero counts and empty rules dropped, ADRs only for rules with counts. */
const normaliseBaseline = (counts: Counts, adrs: Adrs | undefined): Baseline => {
  const kept = normalise(counts)
  const explained = normaliseAdrs(kept, adrs)
  return explained === undefined ? { version: 1, counts: kept } : { version: 1, counts: kept, adrs: explained }
}

interface SaveOptions {
  /** Replace only this rule's counts and keep the others from previous. Needs adr. */
  readonly rule?: string
  /** With rule: the ADR that explains it, relative to root (or absolute, inside it). */
  readonly adr?: string
  /** The consumer root, absolute: where adr must exist. */
  readonly root?: string
  /** The baseline being replaced; needed with rule. */
  readonly previous?: Baseline
  /** True under --affected: the save is refused. */
  readonly scoped?: boolean
}

const ADR_EXAMPLE = "docs/adr/<name>.md"

/** Whether a path relative to the root leaves it (or is the root itself, which is no file). */
const outside = (path: string): boolean => path === "" || path === ".." || path.startsWith("../") || isAbsolute(path)

/**
 * The ADR path to record for rule: adr relative to root, once it is known to name a file inside root (its real path
 * too, so a link can't point outside), and a file, not a folder. Any name or extension is allowed.
 */
const checkAdr = Effect.fnUntraced(function*(
  root: string,
  rule: string,
  adr: string | undefined
): Effect.fn.Return<string, AdrRequired | AdrMissing | FileError, Files> {
  if (adr === undefined) {
    return yield* new AdrRequired({
      rule,
      message: `--save-baseline --rule ${rule} needs --adr ${ADR_EXAMPLE}: the ADR that says why this rule's findings ` +
        `are tolerated. Write it, then run check --save-baseline --rule ${rule} --adr ${ADR_EXAMPLE}.`
    })
  }
  const files = yield* Files
  const absolute = resolve(root, adr)
  const stored = relative(root, absolute)
  if (outside(stored)) {
    return yield* new AdrMissing({
      adr,
      message: `--adr ${adr} is outside the project root ${root}: the ADR must be one of the project's own files, ` +
        `such as ${ADR_EXAMPLE}.`
    })
  }
  if (!(yield* files.exists(absolute))) {
    return yield* new AdrMissing({
      adr,
      message: `--adr ${adr}: no such file in ${root}. Write the ADR that says why ${rule}'s findings are tolerated ` +
        "there first, then save again."
    })
  }
  const real = yield* files.realPath(absolute)
  if (outside(relative(yield* files.realPath(root), real))) {
    return yield* new AdrMissing({
      adr,
      message: `--adr ${adr} links to a file outside the project root ${root}: the ADR must be one of the project's own files.`
    })
  }
  if (!(yield* files.isFile(real))) {
    return yield* new AdrMissing({
      adr,
      message: `--adr ${adr} isn't a file (a folder, say): name the ADR's own file, such as ${ADR_EXAMPLE}.`
    })
  }
  return stored
})

/**
 * The baseline that covers exactly these findings. Zero counts are dropped, so a fixed finding leaves the
 * baseline when it's next saved. Findings that can't be baselined are never saved. Saving one rule needs the ADR
 * that explains it, and records it; saving every rule keeps the ADRs of the rules that remain.
 */
export const save = (
  findings: ReadonlyArray<Finding>,
  options: SaveOptions = {}
): Effect.Effect<Baseline, SaveRefused | AdrRequired | AdrMissing | FileError, Files> =>
  Effect.gen(function*() {
    if (options.scoped === true) {
      return yield* new SaveRefused({
        message: "--save-baseline can't run with --affected: it would drop the counts of every unchecked file. Run it without --affected."
      })
    }
    const current = tally(findings)
    const previousAdrs = options.previous?.adrs
    if (options.rule === undefined) {
      return normaliseBaseline(current, previousAdrs)
    }
    const adr = yield* checkAdr(options.root ?? ".", options.rule, options.adr)
    const { [options.rule]: _replaced, ...kept } = options.previous?.counts ?? {}
    const counts = current[options.rule] === undefined ? kept : { ...kept, [options.rule]: current[options.rule] ?? {} }
    return normaliseBaseline(counts, { ...previousAdrs, [options.rule]: adr })
  })

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

/** Whether the project has an ADR at a path, or the catalog a rule with an id. */
type Has = (name: string) => boolean

/**
 * standard:baseline-unexplained warnings, one per rule with counts whose ADR is unrecorded, or recorded but
 * missing (exists says whether a recorded path names a file in the project). --save-baseline --rule refuses a rule the
 * catalog doesn't have (isKnown), so the fix for one is UNKNOWN_RULE_FIX. It says why first, because the default output
 * prints a warning's fix without its message.
 */
export const unexplained = (baseline: Baseline, exists: Has, isKnown: Has = () => true): ReadonlyArray<Finding> =>
  Object.entries(normalise(baseline.counts)).flatMap(([rule, byFile]): ReadonlyArray<Finding> => {
    const adr = baseline.adrs?.[rule]
    if (adr !== undefined && exists(adr)) {
      return []
    }
    const count = plural(Object.values(byFile).reduce((sum, n) => sum + n, 0), "baselined finding")
    const noAdr = adr === undefined ? " but no ADR" : `, but its ADR ${adr} doesn't exist`
    return [{
      engine: "standard",
      rule: "baseline-unexplained",
      file: BASELINE_FILE,
      severity: "warning",
      message: `${rule} has ${count}${isKnown(rule) ? noAdr : ", but the rule isn't in this version of the standard"}.`,
      fix: isKnown(rule)
        ? `re-save it with --save-baseline --rule ${rule} --adr ${ADR_EXAMPLE}`
        : `${rule} isn't in this version of the standard. ${UNKNOWN_RULE_FIX}`
    }]
  })

/**
 * standard:baseline-growth findings, one per (rule, file) whose count is higher now than at the base ref
 * (a pair or rule the base doesn't have counts as 0). A rule for which isNew is true may grow freely:
 * the change upgrades the standard past that rule's since.
 */
export const growth = (
  current: Baseline,
  atBase: Baseline,
  isNew: (rule: string) => boolean
): ReadonlyArray<Finding> =>
  Object.entries(normalise(current.counts)).flatMap(([rule, byFile]) =>
    isNew(rule) ? [] : Object.entries(byFile).flatMap(([file, now]): ReadonlyArray<Finding> => {
      const before = countOf(atBase.counts, rule, file)
      if (now <= before) {
        return []
      }
      return [{
        engine: "standard",
        rule: "baseline-growth",
        file: BASELINE_FILE,
        severity: "error",
        message: `${BASELINE_FILE} allows ${now} ${rule} in ${file}, up from ${before} at the base ref.`
      }]
    })
  )

const THEN = "in its own PR, then bring this change up to date with it. If this change upgrades the standard and a rule the " +
  "upgrade adds is reported as growth, that PR comes first."

const LIMIT = "check reads a key's ranges, and versions, up to 256 characters, node-semver's limit for a version"

/** The selector reason's fix: what to change in a key's selector, in its parent's range, or in both. */
const selectorFix = ({ applying, declared, parent }: BaseVersionUnknown): string => {
  const selectors = applying.length === 0 ? [] : [
    `At the base, check can't tell whether these overrides of ${PACKAGE} apply to its declared spec "${declared}": ` +
    `${applying.join("; ")}. Drop the selector from the key, or declare the standard as a git tag`
  ]
  const parents = parent === undefined || parent.applying.length === 0 ? [] : [
    `At the base, check can't tell whether the root package's version "${parent.version}" is in the range these overrides ` +
    `of ${PACKAGE} give their parent: ${parent.applying.join("; ")}. Drop that range, so the key starts ` +
    `"${parent.name}>${PACKAGE}"`
  ]
  return `${[...selectors, ...parents].join(". ")} (${LIMIT}), ${THEN}`
}

/** What the base's package.json or overrides leave open, and how to settle it there, by reason. */
const UNKNOWN_FIX: Record<BaseVersionUnknown["reason"], (list: string, error: BaseVersionUnknown) => string> = {
  several: (list) =>
    `At the base, these overrides of ${PACKAGE} all apply, with different values: ${list}. pnpm picks one by an order ` +
    `check doesn't guess. Give them one value, or keep one, ${THEN}`,
  selector: (_, error) => selectorFix(error),
  reference: (list) =>
    `At the base, an override of ${PACKAGE} takes its spec from another package or a catalog: ${list}. Write the version itself, ${THEN}`,
  removed: (list) =>
    `At the base, the overrides that apply remove ${PACKAGE} from the root: ${list}. Another package or install may ` +
    "still run the standard there, so check can't tell its version. If the removal is on purpose, this warning stays " +
    "while the base removes the standard, and growth is still checked with no rule counted as new. While the base " +
    "removes the standard, an upgrade that adds a rule's counts can't pass, so restore the standard at the base first. " +
    `If the standard should be installed at the root, drop the "-" override, ${THEN}`,
  declarations: (list) =>
    `At the base, package.json declares ${PACKAGE} in more than one field with different specs: ${list}. pnpm applies ` +
    `overrides to each; declare the standard once, ${THEN}`
}

/**
 * The standard:baseline-growth warning of a run that counts no rule as new, because the standard's version at the base
 * isn't known: its pnpm-workspace.yaml can't be read, or its overrides or declarations don't say. Which rules are new
 * since the base depends on that version.
 */
export const noneNew = (error: BaseWorkspaceUnreadable | BaseVersionUnknown): Finding => {
  const [cause, fix] = Predicate.isTagged(error, "BaseVersionUnknown")
    ? ["the base doesn't say which standard pnpm installs", UNKNOWN_FIX[error.reason](error.applying.join("; "), error)]
    : [
      "the base's pnpm-workspace.yaml can't be read",
      "If this change upgrades the standard and a rule the upgrade adds is reported as growth, first repair the base's " +
      `pnpm-workspace.yaml in its own PR (line ${error.line}: ${error.reason}), then bring this change up to date with it.`
    ]
  return {
    engine: "standard",
    rule: "baseline-growth",
    file: BASELINE_FILE,
    severity: "warning",
    message: `baseline growth checked with no rule counted as new: ${cause}`,
    fix
  }
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/

const compareVersions = (a: string, b: string): number => {
  const pa = VERSION.exec(a)?.slice(1).map(Number) ?? []
  const pb = VERSION.exec(b)?.slice(1).map(Number) ?? []
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) {
      return diff
    }
  }
  return 0
}

/**
 * isNew for growth: a rule is new when its since is newer than the standard installed at the base ref.
 * Against no standard at all, every rule is new. A rule the catalog doesn't know is never new.
 */
export const isNewSince = (
  since: ReadonlyMap<string, { readonly since: string }>,
  baseVersion: Option.Option<string>
) =>
(rule: string): boolean => {
  if (Option.isNone(baseVersion)) {
    return true
  }
  const entry = since.get(rule)
  return entry !== undefined && compareVersions(entry.since, baseVersion.value) > 0
}

const PackageJson = Schema.fromJsonString(Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  peerDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  pnpm: Schema.optionalKey(Schema.Struct({ overrides: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) })),
  resolutions: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
}))

/**
 * The overrides in the base ref's pnpm-workspace.yaml, given its text; none without the file. Fails when the file can't be
 * read; an override that can't be is left out, and a packages: that can't be changes nothing.
 */
const overridesAt = (text: Option.Option<string>): Effect.Effect<Workspace["overrides"], BaseWorkspaceUnreadable> => {
  const { overrides, unreadable } = workspace(Option.getOrElse(text, () => ""))
  const problem = unreadable.find((entry) => entry.scope === "document")
  return problem === undefined
    ? Effect.succeed(overrides)
    : Effect.fail(new BaseWorkspaceUnreadable({ line: problem.line, reason: problem.reason ?? problem.text }))
}

/** The fields give different specs, and pnpm may install either: overrides are those that may install a peer range. */
const undecided = (found: ReadonlyArray<Declaration>, overrides: ReadonlyArray<string> = []) =>
  new BaseVersionUnknown({
    reason: "declarations",
    declared: found[0]?.spec ?? "",
    applying: [...found.map(({ field, spec }) => `${field} ${JSON.stringify(spec)}`), ...overrides]
  })

/**
 * The spec pnpm installs the standard at, none when no field declares it; fails when its fields give different ones.
 * pnpm 10.32.1 installs a peerDependencies range only when no other field has the package.
 */
const declaredIn = (found: ReadonlyArray<Declaration>): Effect.Effect<Option.Option<string>, BaseVersionUnknown> => {
  const direct = found.filter(({ field }) => field !== "peerDependencies")
  const [declared, ...others] = new Set((direct.length > 0 ? direct : found).map(({ spec }) => spec))
  return others.length === 0 ? Effect.succeed(Option.fromNullishOr(declared)) : Effect.fail(undecided(direct))
}

/**
 * The standard version the consumer root used at ref, from its package.json there: a spec that names a version (an
 * exact "X.Y.Z", an npm alias at one, or a git `vX.Y.Z` tag anywhere in its fragment) gives that version, read by
 * the parser the pin check uses; @standard/rules itself (the repo checking its own package) gives its version at
 * ref; any other spec, such as workspace:*, gives running, so no rule counts as new; no dependency, or no
 * package.json, gives none. When the overrides that pnpm applies (package.json's pnpm.overrides and resolutions, else
 * pnpm-workspace.yaml's overrides) replace the spec, the version is read from theirs instead (R18). It fails when the
 * version isn't known: a pnpm-workspace.yaml that can't be read there, or overrides or declarations that don't say.
 */
export const standardVersionAt = Effect.fnUntraced(function*(
  root: string,
  ref: string,
  running: string
): Effect.fn.Return<
  Option.Option<string>,
  GitFailed | BaselineInvalid | BaseWorkspaceUnreadable | BaseVersionUnknown,
  Git
> {
  const git = yield* Git
  const text = yield* git.show(root, ref, "package.json")
  if (Option.isNone(text)) {
    return Option.none()
  }
  const manifest = yield* Schema.decodeUnknownEffect(PackageJson)(text.value).pipe(
    Effect.mapError((error) => new BaselineInvalid({ file: `${ref}:package.json`, message: error.message }))
  )
  if (manifest.name === PACKAGE) {
    return Option.fromNullishOr(manifest.version)
  }
  const declarations = declarationsOf(manifest, PACKAGE)
  const declaration = yield* declaredIn(declarations)
  if (Option.isNone(declaration)) {
    return Option.none()
  }
  const declared = declaration.value
  const fromWorkspace = yield* overridesAt(yield* git.show(root, ref, "pnpm-workspace.yaml"))
  const overrides = effectiveOverrides(manifest, fromWorkspace)
  const describe = describeOverride(text.value, manifest)
  const spec = yield* Installed.$match(installed(overrides, PACKAGE, declared, manifest), {
    Declared: () => Effect.succeed(declared),
    Overridden: (override) => Effect.succeed(override.spec),
    Unknown: ({ applying, reason }) => {
      const [byParent, others] = splitUnsure(applying, manifest, declared)
      const { name = "", version = "" } = manifest
      const parent = { name, version, applying: byParent.map(describe) }
      return Effect.fail(new BaseVersionUnknown({ reason, declared, applying: others.map(describe), parent }))
    }
  })
  const fromPeer = peerOverrides(overrides, PACKAGE, { declared, installs: spec }, manifest)
  if (fromPeer.length > 0) {
    return yield* undecided(declarations, fromPeer.map(describe))
  }
  // The release itself, without a prerelease or build suffix, as compareVersions reads it.
  const named = /^\d+\.\d+\.\d+/u.exec(parseSpec(spec).version ?? "")?.[0]
  return Option.some(named ?? running)
})

/** A baseline file's text, decoded; file names it in the error. */
export const decode = (file: string, text: string): Effect.Effect<Baseline, BaselineInvalid> =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Baseline))(text).pipe(
    Effect.mapError((error) => new BaselineInvalid({ file, message: error.message }))
  )

const join = (root: string, path: string) => `${root.replace(/\/+$/, "")}/${path}`

/** The consumer's baseline in the working tree; no file is the empty baseline. */
export const read = Effect.fnUntraced(function*(
  root: string
): Effect.fn.Return<Baseline, BaselineInvalid | FileError, Files> {
  const files = yield* Files
  const path = join(root, BASELINE_FILE)
  if (!(yield* files.exists(path))) {
    return empty
  }
  return yield* decode(BASELINE_FILE, yield* files.read(path))
})

/** The consumer's baseline at ref, through git; no file there is the empty baseline. */
export const readAt = Effect.fnUntraced(function*(
  root: string,
  ref: string
): Effect.fn.Return<Baseline, BaselineInvalid | GitFailed, Git> {
  const git = yield* Git
  const text = yield* git.show(root, ref, BASELINE_FILE)
  if (Option.isNone(text)) {
    return empty
  }
  return yield* decode(`${ref}:${BASELINE_FILE}`, text.value)
})

/** The file's text: sorted keys, two-space indent, trailing newline, so saves diff cleanly; no adrs key when none. */
export const encode = (baseline: Baseline): string =>
  `${JSON.stringify(normaliseBaseline(baseline.counts, baseline.adrs), null, 2)}\n`

/** Writes the baseline to `<root>/.standard/baseline.json`. */
export const write = (root: string, baseline: Baseline): Effect.Effect<void, FileError, Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    yield* files.write(join(root, BASELINE_FILE), encode(baseline))
  })
