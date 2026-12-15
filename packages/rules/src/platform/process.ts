import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { Context, Effect, Fiber, Layer, Option, Ref, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

export interface ProcessResult {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

/** An executable shipped by one of this package's own dependencies. */
export interface PackageBin {
  readonly pkg: string
  readonly bin: string
}

export class ProcessFailed extends Schema.TaggedError<ProcessFailed>()("ProcessFailed", {
  command: Schema.String,
  message: Schema.String
}) {}

const BinField = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])
const PackageJson = Schema.Struct({ name: Schema.String, bin: Schema.optionalKey(BinField) })
const decodePackageJson = Schema.decodeUnknownEffect(PackageJson)

const require = createRequire(import.meta.url)
const isString = Schema.is(Schema.String)

const resolveBin = Effect.fnUntraced(function*({ pkg, bin }: PackageBin) {
  const manifestPath = yield* Effect.try({
    try: () => require.resolve(`${pkg}/package.json`),
    catch: () => new ProcessFailed({ command: bin, message: `cannot resolve ${pkg}` })
  })
  const manifest = yield* decodePackageJson(require(manifestPath)).pipe(
    Effect.mapError((error) => new ProcessFailed({ command: bin, message: error.message }))
  )
  const entry = isString(manifest.bin) ? manifest.bin : manifest.bin?.[bin]
  if (entry === undefined) {
    return yield* new ProcessFailed({ command: bin, message: `${pkg} has no bin named ${bin}` })
  }
  return join(dirname(manifestPath), entry)
})

/** How long a command that is stopped has to end by itself before it is killed. */
const GRACE = "5 seconds"

/**
 * Reads a stream into text in the background. text gives what has come so far, once the stream has ended or after
 * GRACE, whichever is first: a process the command started can hold the command's output open long after the command
 * itself has exited, and its run must not wait on it.
 */
const collect = Effect.fnUntraced(function*<E>(stream: Stream.Stream<Uint8Array, E>) {
  const read = yield* Ref.make("")
  const reading = yield* stream.pipe(Stream.decodeText(), Stream.runForEach((text) => Ref.update(read, (all) => all + text)), Effect.forkScoped)
  const text = Fiber.join(reading).pipe(
    Effect.timeoutOption(GRACE),
    Effect.flatMap(Option.match({ onNone: () => Fiber.interrupt(reading), onSome: () => Effect.void })),
    Effect.andThen(Ref.get(read))
  )
  return { reading, text }
})

/** What changes in a command's environment: a name and its value, or undefined to leave the name out. */
type EnvironmentChanges = Readonly<Record<string, string | undefined>>

/**
 * Runs commands and reports stdout, stderr and the exit code; a non-zero exit is a result, not a failure. Interrupting
 * a run, as a timeout does, stops the command and everything in its process group: SIGTERM first, then SIGKILL for
 * what is still there after GRACE. Without the second, a command that ignores the first would be waited on for ever.
 * Once the command has exited, its output is read for at most GRACE more: what a process it started writes after that,
 * while it holds the output open, is lost, and the run doesn't wait for that process to end.
 */
export class Process extends Context.Service<Process, {
  readonly run: (cmd: string, args: ReadonlyArray<string>, cwd: string) => Effect.Effect<ProcessResult, ProcessFailed>
  readonly runBin: (bin: PackageBin, args: ReadonlyArray<string>, cwd: string) => Effect.Effect<ProcessResult, ProcessFailed>
}>()("@standard/rules/platform/Process") {
  /** Every command gets this program's environment as it is. */
  static readonly layer = Layer.effect(Process, Effect.suspend(() => make(undefined)))

  /**
   * Every command gets this program's environment with the changes made: mutants leaves out the variables that would
   * point git at a repository other than the one a command runs in.
   */
  static readonly layerWith = (changes: EnvironmentChanges) => Layer.effect(Process, make(changes))
}

/** The service, whose commands get the environment changes, if there are any. */
const make = Effect.fnUntraced(function*(changes: EnvironmentChanges | undefined) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const environment = changes === undefined ? {} : { env: changes, extendEnv: true }
  const run = (cmd: string, args: ReadonlyArray<string>, cwd: string) =>
    Effect.scoped(
      Effect.gen(function*() {
        const handle = yield* spawner.spawn(ChildProcess.make(cmd, args, { cwd, forceKillAfter: GRACE, ...environment }))
        const [stdout, stderr] = [yield* collect(handle.stdout), yield* collect(handle.stderr)]
        // A failed read is the run's failure, as it was before the reads had a limit.
        const failed = Effect.all([Fiber.join(stdout.reading), Fiber.join(stderr.reading)], { concurrency: "unbounded" }).pipe(Effect.andThen(Effect.never))
        const code = yield* Effect.raceFirst(handle.exitCode, failed)
        const [out, err] = yield* Effect.all([stdout.text, stderr.text], { concurrency: "unbounded" })
        return { stdout: out, stderr: err, code: Number(code) }
      })
    ).pipe(
      Effect.mapError((error) => new ProcessFailed({ command: [cmd, ...args].join(" "), message: String(error) }))
    )
  const runBin = (bin: PackageBin, args: ReadonlyArray<string>, cwd: string) =>
    resolveBin(bin).pipe(Effect.flatMap((script) => run(process.execPath, [script, ...args], cwd)))
  return Process.of({ run, runBin })
})
