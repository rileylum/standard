import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ConfigProvider, Context, Effect, Layer, Option, Ref, Schema } from "effect"
import { currentUser, Files, Git } from "../../platform/index.ts"
import type { ProcessFailed, ProcessResult } from "../../platform/index.ts"
import { filesLayer, gitLayer, processLayer } from "../../platform/testing/index.ts"
import { SessionState } from "../index.ts"

/**
 * The guard's test support: the hook payloads recorded in research §7 (trimmed to the fields the adapters read, the
 * probe's folder spelt /project), an in-memory project with its git, and the environment a caller sets.
 */

export const ROOT = "/project"
const TMP = "/tmp/guard"
export const OWNS = "/slices/slice-2.owns"

export const CLAUDE_SESSION = "996119d6-c197-4eb2-b79e-2e659866a384"
export const CODEX_SESSION = "01a23f09-ed12-7ae2-9dcf-590681c718b7"

type PayloadName =
  | "claude-session-start"
  | "claude-write"
  | "claude-edit"
  | "claude-post-write"
  | "claude-stop"
  | "codex-session-start"
  | "codex-apply-patch"
  | "codex-bash"
  | "codex-stop"

const JsonObject = Schema.Record(Schema.String, Schema.Json)
type JsonObject = typeof JsonObject.Type

/** A recorded payload, as parsed JSON. */
const recorded = (name: PayloadName): JsonObject =>
  Schema.decodeUnknownSync(JsonObject)(
    JSON.parse(readFileSync(fileURLToPath(new URL(`./payloads/${name}.json`, import.meta.url)), "utf8"))
  )

/** A recorded payload as the text a hook gets on stdin, with fields replaced or added. */
export const payload = (name: PayloadName, fields: JsonObject = {}): string => JSON.stringify({ ...recorded(name), ...fields })

/** A Claude tool call on stdin, for a tool and its input. */
export const toolCall = (toolName: string, toolInput: JsonObject, session = CLAUDE_SESSION): string =>
  payload("claude-write", { session_id: session, tool_name: toolName, tool_input: toolInput })

/** A Codex apply_patch on stdin. */
export const patchCall = (patch: string, session = CODEX_SESSION): string =>
  payload("codex-apply-patch", { session_id: session, tool_input: { command: patch } })

/** The guard's private folder when only TMPDIR is set: the user's own, under it. */
export const STATE_ROOT = `${TMP}/standard-guard-${currentUser() ?? "user"}`

/** Where the guard keeps a session's record, whatever its root. */
export const stateFile = (session: string): string => `${STATE_ROOT}/${session}.json`

export const readState = (session: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    return Schema.decodeUnknownSync(Schema.fromJsonString(SessionState))(yield* files.read(stateFile(session)))
  })

/** Writes a project file, as an edit tool or Bash would. */
export const put = (rel: string, content: string) =>
  Effect.gen(function*() {
    yield* (yield* Files).write(`${ROOT}/${rel}`, content)
  })

/** The environment a caller sets; TMPDIR is always the fake's. */
export const withEnv = (env: Readonly<Record<string, string>> = {}) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { TMPDIR: TMP, ...env } }))

/** A check whose exit codes are scripted, in order; once they run out it passes. */
export const checkExits = (...codes: ReadonlyArray<number>) => {
  const queue = [...codes]
  return (): ProcessResult => {
    const code = queue.shift() ?? 0
    return { stdout: code === 0 ? "" : `check output: error standard:forbidden-dependency\n`, stderr: "", code }
  }
}

type Tree = Readonly<Record<string, string>>

/** The in-memory project's git: its commits (path → blob), HEAD, the index, and the blobs by id. */
interface Repo {
  readonly commits: Readonly<Record<string, Tree>>
  readonly head: string | null
  readonly index: Tree
  readonly blobs: Tree
}

/** The project's git, for a test to stage and commit with. */
class ProjectRepo extends Context.Service<ProjectRepo, Ref.Ref<Repo>>()("@standard/rules/guard/testing/ProjectRepo") {}

const blobId = (content: string): string => createHash("sha1").update(content).digest("hex")

const differing = (a: Tree, b: Tree): ReadonlyArray<string> =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((rel) => a[rel] !== b[rel]).sort()

const picked = (tree: Tree, paths: ReadonlyArray<string>): Tree =>
  Object.fromEntries(paths.flatMap((rel) => (tree[rel] === undefined ? [] : [[rel, tree[rel]]])))

/** git's folders for the root, a folder in it that is a repository of its own, and the paths ignore rules hide. */
interface RepoLayout {
  readonly dirs: { readonly gitDir: string; readonly commonDir: string }
  readonly nested: string | undefined
  readonly ignored: (rel: string) => boolean
}

/**
 * A git root at ROOT: every file the in-memory project holds under it is tracked, but the ignored ones, and its first
 * commit, c0, holds them as the project started, as does the index. stage and commit change the index and HEAD. A
 * nested repository has nothing in it that git sees, no index and no commit.
 */
const projectGit = ({ dirs, ignored, nested }: RepoLayout) => Layer.effectContext(
  Effect.gen(function*() {
    const files = yield* Files
    const base = yield* Git
    const contentOf = (rel: string) => files.read(`${ROOT}/${rel}`).pipe(Effect.orDie)
    const listed = files.list(ROOT).pipe(Effect.orDie)
    const hidden = listed.pipe(Effect.map((all) => all.filter(ignored)))
    const own = (root: string) => root === ROOT
    const inner = nested === undefined ? undefined : `${ROOT}/${nested}`
    const rels = (yield* listed).filter((rel) => !ignored(rel))
    const contents = yield* Effect.forEach(rels, contentOf)
    const start = Object.fromEntries(rels.map((rel, at) => [rel, blobId(contents[at] ?? "")]))
    const repo = yield* Ref.make<Repo>({
      commits: { c0: start },
      head: "c0",
      index: start,
      blobs: Object.fromEntries(contents.map((content) => [blobId(content), content]))
    })
    const treeOf = (commit: Option.Option<string>) =>
      Ref.get(repo).pipe(Effect.map((now) => Option.match(commit, { onNone: () => ({}), onSome: (id) => now.commits[id] ?? {} })))
    const worktree = (paths: ReadonlyArray<string>) =>
      Effect.forEach(paths, (rel) =>
        files.exists(`${ROOT}/${rel}`).pipe(
          Effect.flatMap((there) => there ? contentOf(rel).pipe(Effect.map(blobId)) : Effect.succeed(undefined)),
          Effect.orDie
        ))
    const git = Git.of({
      ...base,
      locate: (cwd) =>
        Effect.succeed(
          inner !== undefined && (cwd === inner || cwd.startsWith(`${inner}/`))
            ? { toplevel: inner, gitDir: `${inner}/.git`, commonDir: `${inner}/.git`, prefix: "" }
            : { toplevel: ROOT, ...dirs, prefix: "" }
        ),
      tracked: (root) => (own(root) ? listed.pipe(Effect.map((all) => all.filter((rel) => !ignored(rel)))) : Effect.succeed([])),
      untracked: () => Effect.succeed([]),
      ignoredUnder: (root, dir) => (own(root) ? hidden.pipe(Effect.map((all) => all.filter((rel) => rel.startsWith(`${dir}/`)))) : Effect.succeed([])),
      ignoredNamed: (root, names) =>
        own(root) ? hidden.pipe(Effect.map((all) => all.filter((rel) => names.includes(rel.split("/").at(-1) ?? "")))) : Effect.succeed([]),
      index: (root) =>
        Ref.get(repo).pipe(
          Effect.map((now) =>
            own(root) ? Object.fromEntries(Object.entries(now.index).map(([rel, id]) => [rel, `100644 ${id} 0`])) : {}
          )
        ),
      head: (root) => Ref.get(repo).pipe(Effect.map((now) => (own(root) ? Option.fromNullishOr(now.head) : Option.none()))),
      treeDiff: (_, from, to) => Effect.all([treeOf(from), treeOf(to)]).pipe(Effect.map(([a, b]) => differing(a, b))),
      treeBlobs: (_, commit, paths) => treeOf(Option.some(commit)).pipe(Effect.map((tree) => picked(tree, paths))),
      blob: (_, id) => Ref.get(repo).pipe(Effect.map((now) => now.blobs[id] ?? "")),
      unstaged: (root) =>
        Ref.get(repo).pipe(
          Effect.flatMap((now) =>
            worktree(Object.keys(now.index)).pipe(
              Effect.map((ids) => (own(root) ? Object.keys(now.index).filter((rel, at) => ids[at] !== now.index[rel]) : []))
            )
          )
        ),
      staged: (root) =>
        Ref.get(repo).pipe(
          Effect.flatMap((now) => treeOf(Option.fromNullishOr(now.head)).pipe(Effect.map((head) => (own(root) ? differing(head, now.index) : []))))
        ),
      hashObjects: (_, paths) => worktree(paths).pipe(Effect.map((ids) => ids.map((id) => id ?? "")))
    })
    return Context.make(Git, git).pipe(Context.add(ProjectRepo, repo))
  })
).pipe(Layer.provide(gitLayer({})))

/** git add: stages the project file as it is now, or its removal when it's gone. */
export const stage = (rel: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    const repo = yield* ProjectRepo
    const path = `${ROOT}/${rel}`
    const content = (yield* files.exists(path)) ? yield* files.read(path) : undefined
    yield* Ref.update(repo, (now) => ({
      ...now,
      index: content === undefined
        ? Object.fromEntries(Object.entries(now.index).filter(([key]) => key !== rel))
        : { ...now.index, [rel]: blobId(content) },
      blobs: content === undefined ? now.blobs : { ...now.blobs, [blobId(content)]: content }
    }))
  })

/** git commit: a new HEAD whose tree is the index. */
export const commit = Effect.gen(function*() {
  const repo = yield* ProjectRepo
  yield* Ref.update(repo, (now) => {
    const id = `c${Object.keys(now.commits).length}`
    return { ...now, commits: { ...now.commits, [id]: now.index }, head: id }
  })
})

/** The project's files (paths relative to ROOT) and other absolute files, plus a scripted check. */
export const project = (
  rels: Readonly<Record<string, string>>,
  options: {
    readonly absolute?: Readonly<Record<string, string>>
    readonly check?: () => ProcessResult | Effect.Effect<ProcessResult, ProcessFailed>
    /** git's folders for the root: by default its own .git; a linked worktree's are elsewhere. */
    readonly gitDirs?: { readonly gitDir: string; readonly commonDir: string }
    /** A folder (relative to ROOT) that is a git repository of its own, as `git init` in it would make. */
    readonly nested?: string
    /** The paths (relative to ROOT) an ignore rule hides from git, whenever they exist. */
    readonly ignored?: (rel: string) => boolean
  } = {}
) => {
  const initial = { ...Object.fromEntries(Object.entries(rels).map(([rel, text]) => [`${ROOT}/${rel}`, text])), ...options.absolute }
  const layout: RepoLayout = {
    dirs: options.gitDirs ?? { gitDir: `${ROOT}/.git`, commonDir: `${ROOT}/.git` },
    nested: options.nested,
    ignored: options.ignored ?? (() => false)
  }
  return Layer.mergeAll(
    projectGit(layout).pipe(Layer.provideMerge(filesLayer(initial))),
    processLayer(options.check ?? checkExits())
  )
}

/** A narrow two-module map, and one widened by an edge. */
export const MAP = `${JSON.stringify({ modules: { a: { path: "src/a", mayUse: ["b"] }, b: { path: "src/b", mayUse: [] } } })}\n`
export const NARROWER = `${JSON.stringify({ modules: { a: { path: "src/a", mayUse: [] }, b: { path: "src/b", mayUse: [] } } })}\n`
export const WIDER = `${
  JSON.stringify({
    modules: { a: { path: "src/a", mayUse: ["b", "c"] }, b: { path: "src/b", mayUse: [] }, c: { path: "src/c", mayUse: [] } }
  })
}\n`
