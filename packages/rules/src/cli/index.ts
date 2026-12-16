import { resolve } from "node:path"
import { Console, Effect, Match, Option, Ref, Result, Schema } from "effect"
import { Command, Flag } from "effect/cli"
import { BASELINE_FILE } from "../baseline/index.ts"
import type { Baseline } from "../baseline/index.ts"
import { exitCode, render } from "../findings/index.ts"
import type { ComplexityAdvice } from "../findings/index.ts"
import type { Files, Git, Process } from "../platform/index.ts"
import { pipeline } from "./pipeline.ts"
import type { Deps, Options, Outcome, PipelineFailure } from "./pipeline.ts"

export type { Options } from "./pipeline.ts"
export { AffectedBaseMissing, GrowthBaseMissing, pipeline } from "./pipeline.ts"
export { packageRootsOf } from "./globs.ts"

/** check's exit codes: 0 nothing left to fix, 1 at least one error finding, 2 check itself couldn't run. */
type ExitCode = 0 | 1 | 2

/** What the composition root passes besides the engines: whether CI is set, for the growth check's default. */
export interface RunDeps extends Deps {
  readonly ci: boolean
}

/** Flags that parse but don't make sense together. */
class UsageError extends Schema.TaggedError<UsageError>()("UsageError", { message: Schema.String }) {}

type Failure = PipelineFailure | UsageError

const inFile = (tag: string, file: string, message: string) => `${tag} (${file}): ${message}`

/** Where a consumer finds what the package ships: messages point there, since the repo's README isn't shipped. */
const SHIPPED = "node_modules/@standard/rules"

/**
 * What a missing merge-base says: which check needs it, why git can't find it, and the three ways out. check already
 * falls back to origin/<base> when the clone has no local base, so naming the ref the checkout has comes first.
 */
const baseMissing = (needs: string, base: string, message: string, lastWay: string): string => {
  const branch = base.replace(/^origin\//u, "")
  const tried = base.startsWith("origin/") ? base : `${base} (or origin/${base}, when there's no local ${base})`
  return [
    `${needs} compares with the merge-base of HEAD and ${tried}, but git can't find one: ${message}`,
    "Fix it in one of these ways:",
    "  - pass --base with the base branch as this checkout names it (git branch -a lists them), such as --base origin/main",
    `  - fetch the base branch with its history: actions/checkout with fetch-depth: 0, or git fetch --unshallow origin ${branch}`,
    `  - ${lastWay}`
  ].join("\n")
}

/** A readable message for a failure, written to stderr before exit 2. */
export const describeFailure = (failure: Failure): string =>
  Match.value(failure).pipe(
    Match.tagsExhaustive({
      MapMissing: (error) =>
        [
          `No standard.json in ${error.root}. check needs one there: it lists the project's modules and what each may use, e.g.`,
          `  { "$schema": "${SHIPPED}/schema/standard.schema.json",`,
          `    "modules": { "app": { "path": "src", "mayUse": [] } } }`,
          `${SHIPPED}/schema/standard.schema.json gives its shape, and ${SHIPPED}/docs/adr/context-map.md explains ` +
          "the map. Or pass --root with the folder that holds standard.json."
        ].join("\n"),
      MapInvalid: (error) => ["standard.json is invalid:", ...error.problems.map((problem) => `  - ${problem}`)].join("\n"),
      MissingCatalogEntry: (error) =>
        `No rule doc for ${error.rule}: every rule check reports needs an entry in the catalog. ` +
        "This is a bug in @standard/rules; report it.",
      EngineFailed: (error) => `${error.engine} could not run: ${error.message}`,
      NotAGitRepo: (error) =>
        `check needs a git repository, and ${error.root} is not inside one (${error.message}): check lists the ` +
        "project's files through git. Start one there with git init, then add and commit the files " +
        "(git add -A && git commit -m \"Initial commit\"), or pass --root with a folder inside a repository.",
      GitFailed: (error) => `git ${error.args.join(" ")} failed: ${error.message}`,
      FileError: (error) => `${error.path}: ${error.message}`,
      PackageJsonInvalid: (error) => error.message,
      PackageJsonMissing: (error) =>
        `No package.json in ${error.root}. check reads the project's dependencies and entry points from it: create ` +
        "one there (pnpm init), or pass --root with the folder that holds it.",
      CatalogInvalid: (error) => inFile(error._tag, error.file, error.message),
      BaselineInvalid: (error) => inFile(error._tag, error.file, error.message),
      SaveRefused: (error) => error.message,
      AdrRequired: (error) => error.message,
      AdrMissing: (error) => error.message,
      GrowthBaseMissing: (error) =>
        baseMissing(
          "The baseline growth check (on by default when CI is set)",
          error.base,
          error.message,
          "turn the growth check off for this run with --no-fail-on-baseline-growth"
        ),
      AffectedBaseMissing: (error) =>
        baseMissing(
          "--affected",
          error.base,
          error.message,
          "check the whole project instead: run check without --affected (in CI, the growth check needs the merge-base too)"
        ),
      Unsupported: (error) => error.message,
      TsconfigMissing: (error) =>
        [
          `No tsconfig.json in ${error.root}. check type-checks the project through it (tsc and the Effect diagnostics): ` +
          "create one there that extends the standard's base config, e.g.",
          `  { "extends": "@standard/rules/tsconfig/base.json", "include": ["src"] }`
        ].join("\n"),
      TsconfigInvalid: (error) =>
        [
          "TypeScript reports errors in the project's tsconfig.json, so check can't type-check the project as it is configured:",
          ...error.errors.map((line) => `  ${line}`),
          "Fix them in tsconfig.json (or in the config or package tsc names), then run check again."
        ].join("\n"),
      UsageError: (error) => error.message
    })
  )

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

/** What --save-baseline wrote, for stderr (stdout holds only the findings): one line per rule it now allows. */
export const describeSave = (saved: Baseline, rule: Option.Option<string>): string => {
  const allows = (id: string): string => {
    const byFile = Object.values(saved.counts[id] ?? {})
    return `${id}: ${plural(byFile.reduce((sum, count) => sum + count, 0), "finding")} in ${plural(byFile.length, "file")}`
  }
  if (Option.isSome(rule)) {
    const kept = "the other rules' counts are unchanged"
    return saved.counts[rule.value] === undefined
      ? `Saved ${BASELINE_FILE}: ${rule.value} has no findings in this run, so it allows none; ${kept}.`
      : `Saved ${BASELINE_FILE}: it allows ${allows(rule.value)}; ${kept}.`
  }
  const rules = Object.keys(saved.counts).sort()
  return rules.length === 0
    ? `Saved ${BASELINE_FILE}: this run has no findings that can be baselined, so it allows none.`
    : [`Saved ${BASELINE_FILE}. It allows:`, ...rules.map((id) => `  ${allows(id)}`)].join("\n")
}

const flags = {
  root: Flag.String("root").pipe(
    Flag.withDefault("."),
    Flag.withDescription("The project to check: the folder holding standard.json and package.json.")
  ),
  format: Flag.Literals("format", ["human", "json"]).pipe(
    Flag.withDefault("human"),
    Flag.withDescription("human: one block per error, warnings one line per rule; json: { \"findings\": [...], \"slack\": [...] }, every finding; with --complexity also \"complexity\": [...] and \"unmatched\": {...}, how many functions fallow and oxlint didn't match, or null beside \"oxlintUnavailable\": \"<reason>\" when oxlint's numbers can't be read; or only \"complexityUnavailable\": \"<reason>\" when there is no list.")
  ),
  warnings: Flag.Boolean("warnings").pipe(
    Flag.withDefault(false),
    Flag.withDescription("With human output: list each warning in full, as errors are, not one line per rule.")
  ),
  affected: Flag.Boolean("affected").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Lint and analyse only files changed since the merge-base with --base. Types stay whole-project.")
  ),
  complexity: Flag.Boolean("complexity").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Also list every function's complexity, worst first (advice: never a finding, never baselined, never changes the exit code, even when it can't be read).")
  ),
  base: Flag.String("base").pipe(
    Flag.withDefault("main"),
    Flag.withDescription("The branch --affected and the growth check measure from.")
  ),
  saveBaseline: Flag.Boolean("save-baseline").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Write .standard/baseline.json from this run's baselinable findings. Not with --affected.")
  ),
  rule: Flag.String("rule").pipe(
    Flag.optional,
    Flag.withDescription("With --save-baseline: replace only this rule's counts, e.g. oxlint:eslint/max-lines.")
  ),
  adr: Flag.String("adr").pipe(
    Flag.optional,
    Flag.withDescription("With --save-baseline --rule: the ADR that says why the rule's findings are tolerated, e.g. docs/adr/legacy-big-files.md.")
  ),
  failOnBaselineGrowth: Flag.Boolean("fail-on-baseline-growth").pipe(
    Flag.optional,
    Flag.withDescription("Fail when the baseline allows more than at the base ref. On by default when CI is set.")
  )
}

/** The flags as effect/cli parses them. */
interface Parsed {
  readonly root: string
  readonly format: "human" | "json"
  readonly warnings: boolean
  readonly affected: boolean
  readonly complexity: boolean
  readonly base: string
  readonly saveBaseline: boolean
  readonly rule: Option.Option<string>
  readonly adr: Option.Option<string>
  readonly failOnBaselineGrowth: Option.Option<boolean>
}

const toOptions = (parsed: Parsed, ci: boolean): Effect.Effect<Options, UsageError> => {
  if (Option.isSome(parsed.rule) && !parsed.saveBaseline) {
    return Effect.fail(new UsageError({ message: "--rule only applies with --save-baseline." }))
  }
  if (Option.isSome(parsed.adr) && (!parsed.saveBaseline || Option.isNone(parsed.rule))) {
    return Effect.fail(new UsageError({
      message: "--adr only applies with --save-baseline --rule <id>: it records the ADR that explains that rule's counts."
    }))
  }
  return Effect.succeed({
    root: resolve(parsed.root),
    affected: parsed.affected,
    complexity: parsed.complexity,
    base: parsed.base,
    saveBaseline: parsed.saveBaseline,
    rule: parsed.rule,
    adr: parsed.adr,
    failOnBaselineGrowth: Option.getOrElse(parsed.failOnBaselineGrowth, () => ci)
  })
}

/** Why something couldn't be read, on one line: a tool's message can span several. */
const onOneLine = (reason: string): string => reason.trim().replaceAll(/\s*\n\s*/gu, " ")

/** The outcome's list as render takes it, or why there is none; nothing without the complexity option. */
const adviceOf = (complexity: Outcome["complexity"]): ComplexityAdvice =>
  Option.match(complexity, {
    onNone: () => ({}),
    onSome: Result.match({
      onFailure: ({ message }): ComplexityAdvice => ({ complexityUnavailable: onOneLine(message) }),
      onSuccess: (list): ComplexityAdvice =>
        list.oxlintUnavailable === undefined ? list : { ...list, oxlintUnavailable: onOneLine(list.oxlintUnavailable) }
    })
  })

/** What the complexity option asked for and couldn't be read, and why: one line each, for stderr. */
const missingFrom = ({ complexityUnavailable, oxlintUnavailable }: ComplexityAdvice): ReadonlyArray<string> => [
  ...(complexityUnavailable === undefined ? [] : [`complexity list unavailable: ${complexityUnavailable}`]),
  ...(oxlintUnavailable === undefined ? [] : [`cyclomatic and npath unavailable: ${oxlintUnavailable}`])
]

/** Runs one check: prints the findings (stdout) or the failure (stderr) and gives the exit code. */
const checkOnce = (parsed: Parsed, deps: RunDeps): Effect.Effect<ExitCode, never, Process | Files | Git> =>
  toOptions(parsed, deps.ci).pipe(
    Effect.flatMap((options) => pipeline(options, deps)),
    Effect.map((outcome) => ({ ...outcome, advice: adviceOf(outcome.complexity) })),
    Effect.flatMap(({ advice, findings, saved, slack }) =>
      Console.log(render(findings, parsed.format, {
        warnings: parsed.warnings,
        affected: parsed.affected,
        slack,
        ...advice
      }).trimEnd()).pipe(
        Effect.andThen(Effect.forEach(missingFrom(advice), (line) => Console.error(line), { discard: true })),
        Effect.andThen(Option.match(saved, {
          onNone: () => Effect.void,
          onSome: (baseline) => Console.error(describeSave(baseline, parsed.rule))
        })),
        Effect.as<ExitCode>(exitCode(findings))
      )
    ),
    Effect.catch((error: Failure) => Console.error(describeFailure(error)).pipe(Effect.as<ExitCode>(2)))
  )

/**
 * Parses argv (without node and the script) and runs check. --help and --version print and give 0; a flag error
 * gives 2, like any other failure that stops check from giving a verdict.
 */
export const run = (argv: ReadonlyArray<string>, deps: RunDeps) =>
  Effect.gen(function*() {
    const code = yield* Ref.make<ExitCode>(0)
    const command = Command.make("check", flags, (parsed) =>
      checkOnce(parsed, deps).pipe(Effect.flatMap((result) => Ref.set(code, result))))
    yield* Command.runWith(command, { version: deps.version })(argv).pipe(
      Effect.catch(() => Ref.set(code, 2))
    )
    return yield* Ref.get(code)
  })
