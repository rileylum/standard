import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ConfigProvider, Context, Effect, Layer, Option, Ref, Schema } from "effect"
import { currentUser, Files, Git, GitFailed } from "../../platform/index.ts"
import type { ProcessFailed, ProcessResult } from "../../platform/index.ts"
import { filesLayer, gitLayer, processLayer } from "../../platform/testing/index.ts"
import { SessionState, WorktreeState } from "../index.ts"

/**
 * The guard's test support: the hook payloads recorded in research §7, and a worktree subagent's Write recorded in
 * guard-worktree-subagents' probes/q2 (trimmed to the fields the adapters read, plus the subagent's agent_id; the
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
  /** A Write by a Claude subagent in its own worktree (probes/q2): the parent's session id, cwd the worktree. */
  | "claude-worktree-write"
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

/** The worktree a Claude subagent's recorded Write lands in, relative to ROOT. */
export const SUBAGENT_WORKTREE = ".claude/worktrees/agent-a38eea7ce61262f5c"

/** Where the guard keeps a session's record, whatever its root. */
export const stateFile = (session: string): string => `${STATE_ROOT}/${session}.json`

export const readState = (session: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    return Schema.decodeUnknownSync(Schema.fromJsonString(SessionState))(yield* files.read(stateFile(session)))
  })

/** Where the guard keeps a session's record of a worktree (relative to ROOT): <session>.wt-<sha256(path)[:16]>.json. */
export const worktreeStateFile = (session: string, worktree: string): string =>
  `${STATE_ROOT}/${session}.wt-${createHash("sha256").update(`${ROOT}/${worktree}`).digest("hex").slice(0, 16)}.json`

export const readWorktreeState = (session: string, worktree: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    return Schema.decodeUnknownSync(Schema.fromJsonString(WorktreeState))(yield* files.read(worktreeStateFile(session, worktree)))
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

/**
 * git's folders for the root, a folder in it that is a repository of its own, the paths ignore rules hide, and the
 * linked worktrees of the root's repository under it.
 */
interface RepoLayout {
  readonly dirs: { readonly gitDir: string; readonly commonDir: string }
  readonly nested: string | undefined
  readonly ignored: (rel: string) => boolean
  readonly worktrees: ReadonlyArray<string>
  /** Absolute folders that are in no repository: git can't locate them, or anything under them. */
  readonly notRepos: ReadonlyArray<string>
}

/** git's own folder for a linked worktree: <common dir>/worktrees/<its folder's name>, as git worktree add makes it. */
export const worktreeGitDir = (worktree: string): string => `${ROOT}/.git/worktrees/${worktree.split("/").at(-1) ?? worktree}`

/** Whether a path relative to ROOT is in one of the worktree folders, or is one. */
const inWorktreeOf = (worktrees: ReadonlyArray<string>) => (rel: string): boolean =>
  worktrees.some((folder) => rel === folder || rel.startsWith(`${folder}/`))

/** The checkout a root names: "" for ROOT, a worktree's folder, or none (a nested repository, say). */
const checkoutOf = (worktrees: ReadonlyArray<string>, root: string): string | undefined =>
  root === ROOT ? "" : worktrees.find((folder) => root === `${ROOT}/${folder}`)

/** What git lists in each checkout now: its own files (relative to it), the root's ignored files, and worktree entries. */
const listings = (files: Files["Service"], { ignored, worktrees }: RepoLayout) => {
  const listed = files.list(ROOT).pipe(Effect.orDie)
  const inWorktree = inWorktreeOf(worktrees)
  return {
    /** The files a checkout holds now, relative to it: its own, but the ignored ones (and a worktree's .git file). */
    visible: (key: string) =>
      listed.pipe(
        Effect.map((all) =>
          key === ""
            ? all.filter((rel) => !inWorktree(rel) && !ignored(rel))
            : all.filter((rel) => rel.startsWith(`${key}/`)).map((rel) => rel.slice(key.length + 1)).filter((rel) => rel !== ".git")
        )
      ),
    hidden: listed.pipe(Effect.map((all) => all.filter((rel) => !inWorktree(rel) && ignored(rel)))),
    /** A worktree with files in it, as git lists it from the root: one "<folder>/" entry, ignored or not. */
    folderEntries: (hide: boolean) =>
      listed.pipe(
        Effect.map((all) =>
          worktrees.filter((folder) => ignored(folder) === hide && all.some((rel) => rel.startsWith(`${folder}/`)))
            .map((folder) => `${folder}/`)
        )
      )
  }
}

type Listings = ReturnType<typeof listings>

/** A checkout's git as it starts: its first commit, c0, and its index hold its files as they are now. */
const startRepo = (files: Files["Service"], view: Listings, key: string) =>
  Effect.gen(function*() {
    const at = key === "" ? ROOT : `${ROOT}/${key}`
    const rels = yield* view.visible(key)
    const contents = yield* Effect.forEach(rels, (rel) => files.read(`${at}/${rel}`).pipe(Effect.orDie))
    const start = Object.fromEntries(rels.map((rel, index) => [rel, blobId(contents[index] ?? "")]))
    return yield* Ref.make<Repo>({
      commits: { c0: start },
      head: "c0",
      index: start,
      blobs: Object.fromEntries(contents.map((content) => [blobId(content), content]))
    })
  })

/** Where git's queries find a folder: a worktree's own folders, a nested repository's, or the root's. */
const locateIn = ({ dirs, nested, worktrees }: RepoLayout) => (cwd: string) => {
  const worktree = worktrees.find((folder) => cwd === `${ROOT}/${folder}` || cwd.startsWith(`${ROOT}/${folder}/`))
  const inner = nested === undefined ? undefined : `${ROOT}/${nested}`
  if (worktree !== undefined) {
    return { toplevel: `${ROOT}/${worktree}`, gitDir: worktreeGitDir(worktree), commonDir: `${ROOT}/.git`, prefix: "" }
  }
  return inner !== undefined && (cwd === inner || cwd.startsWith(`${inner}/`))
    ? { toplevel: inner, gitDir: `${inner}/.git`, commonDir: `${inner}/.git`, prefix: "" }
    : { toplevel: ROOT, ...dirs, prefix: "" }
}

/** What git says for a folder in no repository. */
const NOT_A_REPO = "fatal: not a git repository (or any of the parent directories): .git"

/** The queries on a checkout's commits, index and HEAD; a root that is no checkout has none of them. */
const repoQueries = (files: Files["Service"], repoOf: (root: string) => Ref.Ref<Repo> | undefined) => {
  const current = (root: string) => {
    const found = repoOf(root)
    return found === undefined ? Effect.succeed(Option.none<Repo>()) : Ref.get(found).pipe(Effect.map(Option.some))
  }
  const treeOf = (root: string, commit: Option.Option<string>) =>
    current(root).pipe(Effect.map((now): Tree => Option.match(Option.flatMap(now, (repo) => Option.flatMap(commit, (id) => Option.fromNullishOr(repo.commits[id]))), { onNone: () => ({}), onSome: (tree) => tree })))
  const blobsNow = (root: string, paths: ReadonlyArray<string>) =>
    Effect.forEach(paths, (rel) =>
      files.exists(`${root}/${rel}`).pipe(
        Effect.flatMap((there) => there ? files.read(`${root}/${rel}`).pipe(Effect.map(blobId)) : Effect.succeed(undefined)),
        Effect.orDie
      ))
  const indexOf = (root: string) => current(root).pipe(Effect.map((now): Tree => Option.match(now, { onNone: () => ({}), onSome: (repo) => repo.index })))
  return {
    index: (root: string) =>
      indexOf(root).pipe(Effect.map((index) => Object.fromEntries(Object.entries(index).map(([rel, id]) => [rel, `100644 ${id} 0`])))),
    head: (root: string) => current(root).pipe(Effect.map((now) => Option.flatMap(now, (repo) => Option.fromNullishOr(repo.head)))),
    treeDiff: (root: string, from: Option.Option<string>, to: Option.Option<string>) =>
      Effect.all([treeOf(root, from), treeOf(root, to)]).pipe(Effect.map(([a, b]) => differing(a, b))),
    treeBlobs: (root: string, commit: string, paths: ReadonlyArray<string>) =>
      treeOf(root, Option.some(commit)).pipe(Effect.map((tree) => picked(tree, paths))),
    blob: (root: string, id: string) => current(root).pipe(Effect.map((now) => Option.match(now, { onNone: () => "", onSome: (repo) => repo.blobs[id] ?? "" }))),
    unstaged: (root: string) =>
      indexOf(root).pipe(
        Effect.flatMap((index) =>
          blobsNow(root, Object.keys(index)).pipe(Effect.map((ids) => Object.keys(index).filter((rel, at) => ids[at] !== index[rel])))
        )
      ),
    staged: (root: string) =>
      current(root).pipe(
        Effect.flatMap((now) => treeOf(root, Option.flatMap(now, (repo) => Option.fromNullishOr(repo.head))).pipe(
          Effect.flatMap((head) => indexOf(root).pipe(Effect.map((index) => differing(head, index))))
        ))
      ),
    hashObjects: (root: string, paths: ReadonlyArray<string>) => blobsNow(root, paths).pipe(Effect.map((ids) => ids.map((id) => id ?? "")))
  }
}

/**
 * A git root at ROOT: every file the in-memory project holds under it is tracked, but the ignored ones and those in a
 * linked worktree, and its first commit, c0, holds them as the project started, as does the index. stage and commit
 * change the index and HEAD. A linked worktree (a folder relative to ROOT) is a checkout of its own: every file under
 * it is its, tracked (nothing in it is ignored), with its own first commit and index; the root lists it as one
 * "<folder>/" entry, among the untracked files or, when ignored(folder), the ignored ones, as git does. A nested
 * repository has nothing in it that git sees, no index and no commit.
 */
const projectGit = (layout: RepoLayout) => Layer.effectContext(
  Effect.gen(function*() {
    const files = yield* Files
    const base = yield* Git
    const view = listings(files, layout)
    const { worktrees } = layout
    const repo = yield* startRepo(files, view, "")
    const repos = new Map<string, Ref.Ref<Repo>>([["", repo]])
    for (const folder of worktrees) {
      repos.set(folder, yield* startRepo(files, view, folder))
    }
    const repoOf = (root: string) => {
      const key = checkoutOf(worktrees, root)
      return key === undefined ? undefined : repos.get(key)
    }
    const git = Git.of({
      ...base,
      ...repoQueries(files, repoOf),
      locate: (cwd) =>
        layout.notRepos.some((folder) => cwd === folder || cwd.startsWith(`${folder}/`))
          ? Effect.fail(new GitFailed({ args: ["rev-parse"], message: NOT_A_REPO }))
          : Effect.succeed(locateIn(layout)(cwd)),
      worktrees: (root) => Effect.succeed(root === ROOT ? worktrees.map((folder) => `${ROOT}/${folder}`) : []),
      tracked: (root) => {
        const key = checkoutOf(worktrees, root)
        return key === undefined ? Effect.succeed([]) : view.visible(key)
      },
      untracked: (root) => (root === ROOT ? view.folderEntries(false) : Effect.succeed([])),
      ignoredUnder: (root, dir) =>
        root === ROOT
          ? Effect.all([view.hidden, view.folderEntries(true)]).pipe(
            Effect.map(([found, folders]) => [...found, ...folders].filter((rel) => rel.startsWith(`${dir}/`)))
          )
          : Effect.succeed([]),
      ignoredNamed: (root, names) =>
        root === ROOT
          ? view.hidden.pipe(Effect.map((all) => all.filter((rel) => names.includes(rel.split("/").at(-1) ?? ""))))
          : Effect.succeed([])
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
    /**
     * Folders (relative to ROOT) that are linked worktrees of the root's repository, innermost first: the files under
     * each are its checkout, as git worktree add would make it.
     */
    readonly worktrees?: ReadonlyArray<string>
    /** Absolute folders outside ROOT that are in no git repository: locating one fails, as git's own does. */
    readonly notRepos?: ReadonlyArray<string>
  } = {}
) => {
  const initial = { ...Object.fromEntries(Object.entries(rels).map(([rel, text]) => [`${ROOT}/${rel}`, text])), ...options.absolute }
  const layout: RepoLayout = {
    dirs: options.gitDirs ?? { gitDir: `${ROOT}/.git`, commonDir: `${ROOT}/.git` },
    nested: options.nested,
    ignored: options.ignored ?? (() => false),
    worktrees: options.worktrees ?? [],
    notRepos: options.notRepos ?? []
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
