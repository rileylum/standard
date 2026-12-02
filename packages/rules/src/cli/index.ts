import { resolve } from "node:path"
import { Console, Effect, Match, Option, Ref, Schema } from "effect"
import { Command, Flag } from "effect/cli"
import { BASELINE_FILE } from "../baseline/index.ts"
import type { Baseline } from "../baseline/index.ts"
import { exitCode, render } from "../findings/index.ts"
import type { Files, Git, Process } from "../platform/index.ts"
import { pipeline } from "./pipeline.ts"
import type { Deps, Options, PipelineFailure } from "./pipeline.ts"

export type { Options } from "./pipeline.ts"
export { GrowthBaseMissing, pipeline } from "./pipeline.ts"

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

/** A readable message for a failure, written to stderr before exit 2. */
export const describeFailure = (failure: Failure): string =>
  Match.value(failure).pipe(
    Match.tagsExhaustive({
      MapMissing: (error) =>
        `No standard.json in ${error.root}. Create one there (the README's "Write standard.json" shows its shape), ` +
        "or pass --root with the folder that holds it.",
      MapInvalid: (error) => ["standard.json is invalid:", ...error.problems.map((problem) => `  - ${problem}`)].join("\n"),
      MissingCatalogEntry: (error) =>
        `No rule doc for ${error.rule}: every rule check reports needs an entry in the catalog. ` +
        "This is a bug in @standard/rules; report it.",
      EngineFailed: (error) => `${error.engine} could not run: ${error.message}`,
      NotAGitRepo: (error) => `--affected needs a git repository: ${error.message}`,
      GitFailed: (error) => `git ${error.args.join(" ")} failed: ${error.message}`,
      FileError: (error) => `${error.path}: ${error.message}`,
      PackageJsonInvalid: (error) => inFile(error._tag, error.file, error.message),
      CatalogInvalid: (error) => inFile(error._tag, error.file, error.message),
      BaselineInvalid: (error) => inFile(error._tag, error.file, error.message),
      SaveRefused: (error) => error.message,
      GrowthBaseMissing: (error) =>
        [
          `The baseline growth check (on by default when CI is set) compares with the merge-base of HEAD and ${error.base}, ` +
          `but git can't find one: ${error.message}`,
          "Fix it in one of these ways:",
          `  - fetch the base branch with its history: actions/checkout with fetch-depth: 0, or git fetch --unshallow origin ${error.base}`,
          "  - pass --base with a ref this checkout has, such as --base origin/main",
          "  - turn the growth check off for this run with --no-fail-on-baseline-growth"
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
    Flag.withDescription("human: one block per finding; json: { \"findings\": [...] }.")
  ),
  affected: Flag.Boolean("affected").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Lint and analyse only files changed since the merge-base with --base. Types stay whole-project.")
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
  failOnBaselineGrowth: Flag.Boolean("fail-on-baseline-growth").pipe(
    Flag.optional,
    Flag.withDescription("Fail when the baseline allows more than at the base ref. On by default when CI is set.")
  )
}

/** The flags as effect/cli parses them. */
interface Parsed {
  readonly root: string
  readonly format: "human" | "json"
  readonly affected: boolean
  readonly base: string
  readonly saveBaseline: boolean
  readonly rule: Option.Option<string>
  readonly failOnBaselineGrowth: Option.Option<boolean>
}

const toOptions = (parsed: Parsed, ci: boolean): Effect.Effect<Options, UsageError> =>
  Option.isSome(parsed.rule) && !parsed.saveBaseline
    ? Effect.fail(new UsageError({ message: "--rule only applies with --save-baseline." }))
    : Effect.succeed({
      root: resolve(parsed.root),
      affected: parsed.affected,
      base: parsed.base,
      saveBaseline: parsed.saveBaseline,
      rule: parsed.rule,
      failOnBaselineGrowth: Option.getOrElse(parsed.failOnBaselineGrowth, () => ci)
    })

/** Runs one check: prints the findings (stdout) or the failure (stderr) and gives the exit code. */
const checkOnce = (parsed: Parsed, deps: RunDeps): Effect.Effect<ExitCode, never, Process | Files | Git> =>
  toOptions(parsed, deps.ci).pipe(
    Effect.flatMap((options) => pipeline(options, deps)),
    Effect.flatMap(({ findings, saved }) =>
      Console.log(render(findings, parsed.format).trimEnd()).pipe(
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
