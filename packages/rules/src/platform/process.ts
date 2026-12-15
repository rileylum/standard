import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { Context, Duration, Effect, Layer, Schema, Stream } from "effect"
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

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) => stream.pipe(Stream.decodeText(), Stream.mkString)

/** How long a command of layerWith's that is stopped has to end by itself before it is killed. */
const GRACE = Duration.seconds(5)

/** What changes in a command's environment: a name and its value, or undefined to leave the name out. */
type EnvironmentChanges = Readonly<Record<string, string | undefined>>

/**
 * Runs commands and reports stdout, stderr and the exit code; a non-zero exit is a result, not a failure. Interrupting
 * a run, as a timeout does, stops the command and everything in its process group with SIGTERM. With layerWith (the
 * mutants command's), what is still there GRACE later gets SIGKILL, after an interrupt and when a command ends by
 * itself alike: a command that ignores SIGTERM is never waited on for ever. check's commands (layer) get no SIGKILL.
 */
export class Process extends Context.Service<Process, {
  readonly run: (cmd: string, args: ReadonlyArray<string>, cwd: string) => Effect.Effect<ProcessResult, ProcessFailed>
  readonly runBin: (bin: PackageBin, args: ReadonlyArray<string>, cwd: string) => Effect.Effect<ProcessResult, ProcessFailed>
}>()("@standard/rules/platform/Process") {
  /** Every command gets this program's environment as it is. */
  static readonly layer = Layer.effect(Process, Effect.suspend(() => make(undefined)))

  /**
   * Every command gets this program's environment with the changes made, and SIGKILL GRACE after SIGTERM: mutants
   * leaves out the variables that would point git at a repository other than the one a command runs in.
   */
  static readonly layerWith = (changes: EnvironmentChanges) => Layer.effect(Process, make(changes))
}

/**
 * The service. With changes (layerWith), its commands get them and forceKillAfter; without, they are spawned with
 * their folder only.
 */
const make = Effect.fnUntraced(function*(changes: EnvironmentChanges | undefined) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const options = changes === undefined ? {} : { env: changes, extendEnv: true, forceKillAfter: GRACE }
  const run = (cmd: string, args: ReadonlyArray<string>, cwd: string) =>
    Effect.scoped(
      Effect.gen(function*() {
        const handle = yield* spawner.spawn(ChildProcess.make(cmd, args, { cwd, ...options }))
        const [stdout, stderr, code] = yield* Effect.all(
          [collect(handle.stdout), collect(handle.stderr), handle.exitCode],
          { concurrency: "unbounded" }
        )
        return { stdout, stderr, code: Number(code) }
      })
    ).pipe(
      Effect.mapError((error) => new ProcessFailed({ command: [cmd, ...args].join(" "), message: String(error) }))
    )
  const runBin = (bin: PackageBin, args: ReadonlyArray<string>, cwd: string) =>
    resolveBin(bin).pipe(Effect.flatMap((script) => run(process.execPath, [script, ...args], cwd)))
  return Process.of({ run, runBin })
})
