import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { Context, Effect, Layer, Schema, Stream } from "effect"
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

/** Runs commands and reports stdout, stderr and the exit code; a non-zero exit is a result, not a failure. */
export class Process extends Context.Service<Process, {
  readonly run: (cmd: string, args: ReadonlyArray<string>, cwd: string) => Effect.Effect<ProcessResult, ProcessFailed>
  readonly runBin: (bin: PackageBin, args: ReadonlyArray<string>, cwd: string) => Effect.Effect<ProcessResult, ProcessFailed>
}>()("@standard/rules/platform/Process") {
  static readonly layer = Layer.effect(
    Process,
    Effect.gen(function*() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const run = (cmd: string, args: ReadonlyArray<string>, cwd: string) =>
        Effect.scoped(
          Effect.gen(function*() {
            const handle = yield* spawner.spawn(ChildProcess.make(cmd, args, { cwd }))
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
  )
}
