import { Context, Effect, Layer, Ref } from "effect"
import { Files, Git, GitFailed, type PackageBin, Process, type ProcessFailed, type ProcessResult } from "../index.ts"

export interface ProcessCall {
  readonly cmd: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  /** Set when the call came through runBin; cmd is then the bin name. */
  readonly bin?: PackageBin
}

/** Every call the Process test layer received, in order. */
export class ProcessCalls extends Context.Service<ProcessCalls, Ref.Ref<ReadonlyArray<ProcessCall>>>()(
  "@standard/rules/platform/testing/ProcessCalls"
) {}

export type Respond = (call: ProcessCall) => ProcessResult | Effect.Effect<ProcessResult, ProcessFailed>

/** A Process that answers every call with respond, and records it in ProcessCalls. */
export const processLayer = (respond: Respond): Layer.Layer<Process | ProcessCalls> =>
  Layer.effectContext(
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<ProcessCall>>([])
      const answer = (call: ProcessCall) =>
        Ref.update(calls, (all) => [...all, call]).pipe(
          Effect.andThen(Effect.suspend(() => {
            const result = respond(call)
            return Effect.isEffect(result) ? result : Effect.succeed(result)
          }))
        )
      const process = Process.of({
        run: (cmd, args, cwd) => answer({ cmd, args, cwd }),
        runBin: (bin, args, cwd) => answer({ cmd: bin.bin, args, cwd, bin })
      })
      return Context.make(Process, process).pipe(Context.add(ProcessCalls, calls))
    })
  )

/** An in-memory Files holding the given path → content map. */
export const filesLayer = (initial: Readonly<Record<string, string>>): Layer.Layer<Files> =>
  Layer.effect(
    Files,
    Effect.gen(function*() {
      const store = yield* Ref.make(new Map(Object.entries(initial)))
      const prefix = (dir: string) => (dir.endsWith("/") ? dir : `${dir}/`)
      return Files.of({
        read: (path) =>
          Ref.get(store).pipe(
            Effect.flatMap((files) => {
              const content = files.get(path)
              return content === undefined
                ? Effect.die(new Error(`filesLayer: no file ${path}`))
                : Effect.succeed(content)
            })
          ),
        write: (path, content) => Ref.update(store, (files) => new Map(files).set(path, content)),
        exists: (path) =>
          Ref.get(store).pipe(
            Effect.map((files) => files.has(path) || [...files.keys()].some((key) => key.startsWith(prefix(path))))
          ),
        list: (dir) =>
          Ref.get(store).pipe(
            Effect.map((files) =>
              [...files.keys()]
                .filter((key) => key.startsWith(prefix(dir)))
                .map((key) => key.slice(prefix(dir).length))
                .sort()
            )
          )
      })
    })
  )

const unscripted = (method: string) => () =>
  Effect.fail(new GitFailed({ args: [method], message: `gitLayer: ${method} is not scripted` }))

/** A Git whose methods are the given scripts; any other method fails with GitFailed. */
export const gitLayer = (script: Partial<Git["Service"]>): Layer.Layer<Git> =>
  Layer.succeed(
    Git,
    Git.of({
      mergeBase: unscripted("mergeBase"),
      changedFiles: unscripted("changedFiles"),
      untracked: unscripted("untracked"),
      tracked: unscripted("tracked"),
      show: unscripted("show"),
      ...script
    })
  )
