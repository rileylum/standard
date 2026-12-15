import { Console, Effect, Match, Option, Ref } from "effect"
import { CliOutput, Command, Flag } from "effect/cli"
import type { MutantsFailed } from "./model.ts"
import { render } from "./report.ts"
import type { Report } from "./report.ts"
import { run } from "./run.ts"
import type { Outcome } from "./run.ts"
import { oneLine } from "./text.ts"

/**
 * 0: the report is printed, whatever it says, fallow's own score gate included. 2: there is none, and one line on
 * stderr says why; or fallow couldn't start, and the report is printed and says so.
 */
type ExitCode = 0 | 2

/** What the report couldn't measure, for stderr, as check says it of --complexity: the human report has no reason. */
const missingFrom = ({ newTestsUnavailable }: Report) =>
  newTestsUnavailable === undefined ? Effect.void : Console.error(`new tests unavailable: ${newTestsUnavailable}`)

/** What the tests can still do, the same sentence as in the READMEs and docs/mutants.md. */
const RISK = "The tests run with your rights, your network and the tokens in your environment: a mutant that turns off a " +
  "check in the code they run can make that code publish, delete or send what it otherwise wouldn't."

const ABOUT = "Changes the code of this branch a little at a time, with fallow mutation, and reports which changes its " +
  "tests don't notice. It takes minutes and it is advice: run it by hand, before review. Neither the guard's check at " +
  "Stop nor CI runs it. It exits 0 with the report, whatever the report says, fallow's own score gate included; 2 when " +
  "it can't make a report, or when fallow couldn't run: the report is still printed then, and says why. " +
  RISK

const flags = {
  base: Flag.String("base").pipe(
    Flag.withDefault("main"),
    Flag.withDescription(
      "What the branch is compared with: its changes count from the merge-base of HEAD and this branch, tag or commit. " +
        "Default: main, or origin/main when there is no local main."
    )
  ),
  max: Flag.Int("max").pipe(
    Flag.filter((max) => max >= 0, (max) => `--max is a whole number from 0 up, not ${max}`),
    Flag.withDefault(60),
    Flag.withDescription("The most mutants that a test covers to run, in fallow's rank order; 0 runs all. Default: 60.")
  ),
  format: Flag.Literals("format", ["human", "json"]).pipe(
    Flag.withDefault("human"),
    Flag.withDescription("human: what wasn't killed, a line each; json: every mutant, the new tests and the warnings. Default: human.")
  ),
  vitestProject: Flag.String("vitest-project").pipe(
    Flag.optional,
    Flag.withDescription(
      "The one vitest project whose tests run (fallow's --runner-project, vitest's --project). Default: every project, " +
        "for fallow (as its committed config selects) and for mutants' own runs of the new tests. A committed fallow " +
        "config that sets mutation.runnerProjects or mutation.runnerConfig limits fallow only: name its project here " +
        "to run the same tests everywhere."
    )
  )
}

/** Help and the version as usual. Flags that don't parse print nothing here: cli says why, on one line. */
const presenter = CliOutput.layerPresenter({
  present: (event) =>
    Match.value(event).pipe(
      Match.tag("InvalidInvocation", () => Effect.void),
      Match.orElse((asked) => CliOutput.defaultPresenter.present(asked))
    )
})

/**
 * Parses argv (without node and the script), prints the report on the repository that holds the working directory, and
 * gives the exit code.
 */
export const cli = Effect.fnUntraced(function*(argv: ReadonlyArray<string>, version: string) {
  const code = yield* Ref.make<ExitCode>(0)
  const failed = (why: string) => Console.error(`mutants: ${oneLine(why)}`).pipe(Effect.andThen(Ref.set(code, 2)))
  const printed = (format: "human" | "json") => ({ failed: notStarted, report, said }: Outcome) =>
    Console.log(render(report, format, said).trimEnd()).pipe(
      Effect.andThen(Option.isSome(notStarted) ? Effect.void : missingFrom(report)),
      Effect.andThen(Option.match(notStarted, { onNone: () => Effect.void, onSome: (why) => failed(`fallow didn't run: ${why}`) }))
    )
  const command = Command.make("mutants", flags, ({ base, format, max, vitestProject }) =>
    run({ base, max, project: vitestProject }).pipe(
      Effect.flatMap(printed(format)),
      Effect.catch(({ message }: MutantsFailed) => failed(message))
    )).pipe(Command.withDescription(ABOUT))
  yield* Command.runWith(command, { version })(argv).pipe(
    Effect.provide(presenter),
    Effect.catchTag("ShowHelp", ({ errors }) => failed(errors.map(({ message }) => message).join("; "))),
    Effect.catch(({ message }) => failed(message))
  )
  return yield* Ref.get(code)
})
