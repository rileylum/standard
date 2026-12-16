import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { Effect, Ref } from "effect"
import { Files, Process } from "../platform/index.ts"
import type { ProcessFailed, ProcessResult } from "../platform/index.ts"
import { MutantsFailed } from "./model.ts"
import { folderForTests } from "./scratch.ts"
import { oneLine } from "./text.ts"

/**
 * The commands mutants starts that run the project's code: the install, the related run, fallow and each new-test
 * run. Each writes its stdout and stderr to files, which are read once it has exited: a process it leaves running
 * holds those files open, not a pipe of mutants', so mutants waits for the command and not for what it left. With a
 * user systemd, each runs in a systemd user scope of its own, and the scope is killed as soon as the command exits,
 * and on a failure or an interrupt: nothing it started in the scope outlives the next step, not even a child in a
 * session of its own (setsid). What a test asks the user's service manager to start (systemd-run --user,
 * or anything else over D-Bus) runs outside the scope and isn't contained: the tests' environment leaves out the
 * session bus and the runtime folder, so the plain way fails, but a test that finds the bus by itself still can. So can
 * one that moves a process of its own into another cgroup the user owns (by writing its pid to that cgroup's
 * cgroup.procs): the kill is of the scope, and such a process is no longer in it. mutants guards against what a mutant
 * makes the tests do by accident, not against a test written to escape; both are documented limits.
 * Without a user systemd (containers, macOS, some CI), only the command's process group is stopped when the command
 * ends or is interrupted (Process.layerWith: SIGTERM, then SIGKILL), and a descendant in a session or process group of
 * its own (setsid) can outlive the run.
 */

export interface Children {
  /** Runs the command, in a scope of its own when there is a user systemd. */
  readonly run: (cmd: string, args: ReadonlyArray<string>, cwd: string) => Effect.Effect<ProcessResult, ProcessFailed | MutantsFailed>
  /** Whether the commands run in scopes. */
  readonly scoped: boolean
  /** A line for each scope that couldn't be killed, naming it. */
  readonly warnings: Effect.Effect<ReadonlyArray<string>>
}

/**
 * sh's line that runs a command with its stdout in the file $1 and its stderr in $2: "sh -c INTO_FILES sh <out> <err>
 * <command> <arguments>". The command takes the shell's place (exec), so it is the process that Process.run waits for
 * and a timeout stops.
 */
const INTO_FILES = 'out=$1 err=$2; shift 2; exec "$@" >"$out" 2>"$err"'

/** What systemctl --user is-system-running answers when a user manager runs; degraded is one that runs. */
const RUNNING = /^(?:initializing|starting|running|degraded|maintenance)$/u

/** systemd-run's own failure to make the scope, not the command's (it says "Failed to …" then). */
const NO_SCOPE = /^Failed to (?:start transient scope unit|create bus connection|connect to bus|find executable)/mu

/** A unit that is already gone: its processes all ended, so there is nothing to kill. */
const GONE = /not loaded|not found|does not exist/iu

/** Whether a user systemd answers here. */
const hasUserSystemd = Effect.gen(function*() {
  const answer = yield* (yield* Process).run("systemctl", ["--user", "is-system-running"], "/").pipe(
    Effect.orElseSucceed((): ProcessResult => ({ stdout: "", stderr: "", code: 1 }))
  )
  return RUNNING.test(answer.stdout.trim())
})

/** The commands of one run of mutants: their scopes are named standard-mutants-<this run>-<n>. */
export const children = Effect.gen(function*() {
  const process = yield* Process
  const files = yield* Files
  const scoped = yield* hasUserSystemd
  const run = randomBytes(4).toString("hex")
  const count = yield* Ref.make(0)
  const warnings = yield* Ref.make<ReadonlyArray<string>>([])
  const kill = (unit: string) =>
    process.run("systemctl", ["--user", "kill", "--signal=SIGKILL", `${unit}.scope`], "/").pipe(
      Effect.flatMap((result) =>
        result.code === 0 || GONE.test(result.stderr)
          ? Effect.void
          : Ref.update(warnings, (all) => [...all, `couldn't kill the systemd scope ${unit}.scope: ${oneLine(result.stderr)}`])),
      Effect.catch(({ message }) => Ref.update(warnings, (all) => [...all, `couldn't kill the systemd scope ${unit}.scope: ${oneLine(message)}`]))
    )
  const inScope = (cmd: string, args: ReadonlyArray<string>, cwd: string) =>
    Effect.acquireUseRelease(
      Ref.updateAndGet(count, (n) => n + 1).pipe(Effect.map((n) => `standard-mutants-${run}-${n}`)),
      (unit) =>
        process.run("systemd-run", ["--user", "--scope", "--quiet", `--unit=${unit}`, "--", cmd, ...args], cwd).pipe(
          Effect.flatMap((result) =>
            result.code !== 0 && NO_SCOPE.test(result.stderr)
              ? Effect.fail(new MutantsFailed({ message: `couldn't start a systemd user scope: ${oneLine(result.stderr)}` }))
              : Effect.succeed(result))
        ),
      (unit) => kill(unit)
    )
  const start = scoped ? inScope : (cmd: string, args: ReadonlyArray<string>, cwd: string) => process.run(cmd, args, cwd)
  // What the shell or systemd-run says itself (it can't make a file, a scope that won't start) stays on stderr's pipe.
  const read = (path: string) => files.read(path).pipe(Effect.orElseSucceed(() => ""))
  const intoFiles = (cmd: string, args: ReadonlyArray<string>, cwd: string) =>
    Effect.gen(function*() {
      const folder = yield* folderForTests
      const [out, err] = [join(folder, "stdout"), join(folder, "stderr")]
      const ended = yield* start("sh", ["-c", INTO_FILES, "sh", out, err, cmd, ...args], cwd)
      const result: ProcessResult = { stdout: yield* read(out), stderr: `${ended.stderr}${yield* read(err)}`, code: ended.code }
      return result
    }).pipe(
      Effect.scoped,
      Effect.provideService(Files, files),
      Effect.catchTag("FileError", ({ message }) => Effect.fail(new MutantsFailed({ message: `scratch folder failed: ${message}` })))
    )
  const made: Children = {
    run: intoFiles,
    scoped,
    warnings: Ref.get(warnings)
  }
  return made
})
