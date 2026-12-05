import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Context, Effect, Layer, Option, Ref, Schema } from "effect"
import { Files, Git, GitFailed, Process } from "../index.ts"
import type { PackageBin, ProcessFailed, ProcessResult } from "../index.ts"

interface ProcessCall {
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

type Respond = (call: ProcessCall) => ProcessResult | Effect.Effect<ProcessResult, ProcessFailed>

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

const prefix = (dir: string) => (dir.endsWith("/") ? dir : `${dir}/`)

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

/**
 * An in-memory Files holding the given path → content map: a path it holds is a file, and one that only begins the
 * paths of others is a folder. links maps a symbolic link's path to its target, for realPath and hash; reads don't
 * follow them, so give a linked file's content under the path that's read.
 */
export const filesLayer = (
  initial: Readonly<Record<string, string>>,
  links: Readonly<Record<string, string>> = {}
): Layer.Layer<Files> =>
  Layer.effect(
    Files,
    Effect.gen(function*() {
      const store = yield* Ref.make(new Map(Object.entries(initial)))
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
        isFile: (path) => Ref.get(store).pipe(Effect.map((files) => files.has(path))),
        list: (dir) =>
          Ref.get(store).pipe(
            Effect.map((files) =>
              [...files.keys()]
                .flatMap((key) => (key.startsWith(prefix(dir)) ? [key.slice(prefix(dir).length)] : []))
                .sort()
            )
          ),
        realPath: (path) => {
          const link = Object.keys(links).find((from) => path === from || path.startsWith(prefix(from)))
          return Effect.succeed(link === undefined ? path : `${links[link] ?? link}${path.slice(link.length)}`)
        },
        rename: (from, to) =>
          Ref.get(store).pipe(
            Effect.flatMap((files) => {
              const content = files.get(from)
              return content === undefined
                ? Effect.die(new Error(`filesLayer: no file ${from}`))
                : Ref.set(store, new Map([...files].filter(([key]) => key !== from)).set(to, content))
            })
          ),
        hash: (path) =>
          Ref.get(store).pipe(
            Effect.flatMap((files) => {
              const target = links[path]
              const content = target ?? files.get(path)
              return content === undefined
                ? Effect.die(new Error(`filesLayer: no file ${path}`))
                : Effect.succeed(sha256(content))
            })
          ),
        tempDirectory: Effect.succeed("/tmp/files-layer"),
        privateFolder: () => Effect.void
      })
    })
  )

const unscripted = (method: string) => () =>
  Effect.fail(new GitFailed({ args: [method], message: `gitLayer: ${method} is not scripted` }))

/**
 * A Git whose methods are the given scripts; any other method fails with GitFailed, except these defaults: hasCommit
 * says every ref exists; trackedIgnored, missing, worktrees, ignoredUnder and ignoredNamed find nothing; and the index, HEAD and
 * diff queries see a repo with nothing staged and no commit.
 */
export const gitLayer = (script: Partial<Git["Service"]>): Layer.Layer<Git> =>
  Layer.succeed(
    Git,
    Git.of({
      mergeBase: unscripted("mergeBase"),
      hasCommit: () => Effect.succeed(true),
      changedFiles: unscripted("changedFiles"),
      deletedFiles: unscripted("deletedFiles"),
      untracked: unscripted("untracked"),
      tracked: unscripted("tracked"),
      trackedIgnored: () => Effect.succeed([]),
      missing: () => Effect.succeed([]),
      show: unscripted("show"),
      locate: unscripted("locate"),
      worktrees: () => Effect.succeed([]),
      ignoredUnder: () => Effect.succeed([]),
      ignoredNamed: () => Effect.succeed([]),
      index: () => Effect.succeed({}),
      head: () => Effect.succeed(Option.none()),
      treeDiff: () => Effect.succeed([]),
      treeBlobs: () => Effect.succeed({}),
      blob: unscripted("blob"),
      unstaged: () => Effect.succeed([]),
      staged: () => Effect.succeed([]),
      hashObjects: unscripted("hashObjects"),
      ...script
    })
  )

/** A real tool run as an acl module's testing/recordings stores it, with the fixture root stored as /fixture. */
const Recording = Schema.Struct({ fixture: Schema.String, code: Schema.Int, stdout: Schema.String, stderr: Schema.String })
type Recording = typeof Recording.Type

/**
 * Where an acl module's testing/ keeps the recording of a fixture run: testing/<folder>/<fixture>.json, with the
 * fixture's "/" spelled "__" (violations/x → violations__x.json). moduleUrl is the testing module's import.meta.url.
 */
const recordingPath = (moduleUrl: string, folder: string, fixture: string): string =>
  fileURLToPath(new URL(`./${folder}/${fixture.replace("/", "__")}.json`, moduleUrl))

/**
 * An acl module's recordings of real tool runs on the given fixtures, read and checked when the module loads, and
 * the file each lives in, for test:real to rewrite under RECORD=1. folder, under testing/, defaults to recordings; a
 * module that records a second command keeps it in a folder of its own.
 */
export const recordedRuns = <const F extends string>(
  moduleUrl: string,
  fixtures: readonly [F, ...ReadonlyArray<F>],
  folder = "recordings"
) => {
  const decode = Schema.decodeUnknownSync(Schema.Record(Schema.Literals(fixtures), Recording))
  const recordings: Readonly<Record<F, Recording>> = decode(
    Object.fromEntries(
      fixtures.map((fixture) => [fixture, JSON.parse(readFileSync(recordingPath(moduleUrl, folder, fixture), "utf8"))])
    )
  )
  return { recordings, recordingFile: (fixture: string): string => recordingPath(moduleUrl, folder, fixture) }
}
