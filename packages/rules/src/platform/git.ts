import { relative } from "node:path"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { Process } from "./process.ts"
import type { ProcessResult } from "./process.ts"

export class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  args: Schema.Array(Schema.String),
  message: Schema.String
}) {}

/**
 * Which ignore rules a query applies: git's own (.gitignore files, .git/info/exclude and the global excludes file), or
 * .ignore files, which git doesn't read but tools that walk the tree (fallow among them) obey.
 */
type IgnoreSource = "git" | ".ignore"

/** `ls-files --stage -z` entries ("<mode> <blob> <stage>\t<path>") as path → "<mode> <blob> <stage>", a conflicted path's stages joined with ",". */
const indexEntries = (out: string) => {
  const stages = new Map<string, ReadonlyArray<string>>()
  for (const entry of out.split("\0")) {
    const tab = entry.indexOf("\t")
    if (tab > 0) {
      stages.set(entry.slice(tab + 1), [...(stages.get(entry.slice(tab + 1)) ?? []), entry.slice(0, tab)])
    }
  }
  return Object.fromEntries([...stages].map(([path, entries]) => [path, entries.join(",")]))
}

/** `ls-tree -z` entries ("<mode> <type> <object>\t<path>") as path → object. */
const treeEntries = (out: string) =>
  Object.fromEntries(out.split("\0").flatMap((entry) => {
    const tab = entry.indexOf("\t")
    const object = entry.slice(0, tab).split(" ")[2]
    return tab > 0 && object !== undefined ? [[entry.slice(tab + 1), object] as const] : []
  }))

/** Whether path lies strictly under folder: inside it, not the folder itself. */
const isUnder = (folder: string, path: string): boolean => path.startsWith(folder.endsWith("/") ? folder : `${folder}/`)

/**
 * Folders, as path segments, in name order, except that a folder comes before any folder holding it (innermost
 * first), so the first one holding a path is the innermost.
 */
const innermostFirst = (a: string, b: string): number => {
  const left = a.split("/")
  const right = b.split("/")
  for (let at = 0; at < Math.min(left.length, right.length); at += 1) {
    const [x = "", y = ""] = [left[at], right[at]]
    if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return right.length - left.length
}

/**
 * `worktree list --porcelain -z` records ("worktree <path>", then "HEAD …", "branch …", "prunable …" and so on, each
 * line NUL-ended, a record ended by an empty line) as each worktree's path, those git calls prunable (its folder is
 * gone) left out.
 */
const worktreeRecords = (out: string): ReadonlyArray<string> =>
  out.split("\0\0").flatMap((record) => {
    const lines = record.split("\0")
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length)
    return path === undefined || lines.some((line) => line.startsWith("prunable")) ? [] : [path]
  })

/** How the layer runs git in a root: the raw result, its stdout when it exits 0, or its NUL-separated paths. */
interface Runner {
  readonly exec: (root: string, args: ReadonlyArray<string>) => Effect.Effect<ProcessResult, GitFailed>
  readonly git: (root: string, args: ReadonlyArray<string>) => Effect.Effect<string, GitFailed>
  readonly paths: (root: string, args: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>, GitFailed>
}

/** The queries the guard compares a session's start with: git's index, HEAD, trees and blobs. */
const historyQueries = ({ exec, git, paths }: Runner) => ({
  index: (root: string) => git(root, ["ls-files", "-z", "--stage"]).pipe(Effect.map(indexEntries)),
  head: (root: string) =>
    exec(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).pipe(
      Effect.flatMap((result) =>
        result.code === 0 || result.code === 1
          ? Effect.succeed(result.code === 0 ? Option.some(result.stdout.trim()) : Option.none())
          : Effect.fail(new GitFailed({ args: ["rev-parse", "HEAD"], message: result.stderr.trim() }))
      )
    ),
  treeDiff: (root: string, from: Option.Option<string>, to: Option.Option<string>) => {
    if (Option.isSome(from) && Option.isSome(to)) {
      return paths(root, ["diff", "-z", "--name-only", "--no-renames", from.value, to.value])
    }
    const only = Option.orElse(from, () => to)
    return Option.isSome(only) ? paths(root, ["ls-tree", "-r", "-z", "--name-only", only.value]) : Effect.succeed([])
  },
  treeBlobs: (root: string, commit: string, wanted: ReadonlyArray<string>) =>
    wanted.length === 0 ? Effect.succeed({}) : git(root, ["ls-tree", "-z", commit, "--", ...wanted]).pipe(Effect.map(treeEntries)),
  blob: (root: string, id: string) => git(root, ["cat-file", "blob", id]),
  unstaged: (root: string) => paths(root, ["diff", "-z", "--name-only", "--no-renames"]),
  staged: (root: string) => paths(root, ["diff", "-z", "--name-only", "--no-renames", "--cached"]),
  hashObjects: (root: string, files: ReadonlyArray<string>) =>
    files.length === 0
      ? Effect.succeed([])
      : git(root, ["hash-object", "--", ...files]).pipe(Effect.map((out) => out.split("\n").filter((id) => id !== "")))
})

/** A folder's place in its working tree, from `rev-parse --show-prefix`: "" at the toplevel, else "a/b" (no trailing /). */
const prefixOf = (line: string | undefined): string => (line ?? "").replace(/\/$/u, "")

/** The real path of a folder in a working tree: its toplevel (a real path, as git gives it) joined with its prefix. */
const realFolder = (toplevel: string, prefix: string): string => (prefix === "" ? toplevel : `${toplevel}/${prefix}`)

/** The linked worktrees strictly under a root, as Git.worktrees says. */
const worktreesOf = (git: Runner["git"]) => (root: string) =>
  Effect.all([
    git(root, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--show-prefix"]),
    git(root, ["worktree", "list", "--porcelain", "-z"])
  ]).pipe(
    Effect.map(([found, list]) => {
      const [toplevel = "", prefix] = found.split("\n")
      const under = realFolder(toplevel, prefixOf(prefix))
      return worktreeRecords(list).filter((path) => isUnder(under, path)).sort(innermostFirst)
    })
  )

/** Read-only git queries. Every path in and out is relative to root. */
export class Git extends Context.Service<Git, {
  readonly mergeBase: (root: string, ref: string) => Effect.Effect<string, GitFailed>
  /** Whether ref names a commit in this clone: a branch, remote branch, tag or sha it has. */
  readonly hasCommit: (root: string, ref: string) => Effect.Effect<boolean, GitFailed>
  /** Files that differ between `from` and the working tree; deletions are left out, a rename gives its new path. */
  readonly changedFiles: (root: string, from: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** Files that exist at `from` and are gone from the working tree; a rename isn't a deletion. */
  readonly deletedFiles: (root: string, from: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** Untracked files that git does not ignore. */
  readonly untracked: (root: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  readonly tracked: (root: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** Tracked files that are gone from the working tree: deleted, and the deletion not staged. */
  readonly missing: (root: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** Tracked files that an ignore rule from source matches, though git still tracks them. */
  readonly trackedIgnored: (root: string, source: IgnoreSource) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /**
   * The working tree that holds cwd, and its git folders (a linked worktree's own and the shared one), all absolute;
   * prefix is cwd's folder relative to the toplevel ("" at the toplevel, no trailing /).
   */
  readonly locate: (
    cwd: string
  ) => Effect.Effect<
    { readonly toplevel: string; readonly gitDir: string; readonly commonDir: string; readonly prefix: string },
    GitFailed
  >
  /**
   * The real path of every linked worktree of root's repository that lies strictly under root (a git toplevel, or a
   * folder in one, as check --root can name): the main checkout, root itself, worktrees outside root and ones whose
   * folder is gone are left out. Sorted, innermost first when one holds another. Unlike the other queries, these paths
   * are absolute. A worktree folder that holds a path the project tracks is still listed: worktreeLayout sorts those out.
   */
  readonly worktrees: (root: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** Untracked files under dir (relative to root) that an ignore rule hides, each listed on its own. */
  readonly ignoredUnder: (root: string, dir: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /**
   * Untracked files with one of these names, at any depth, that an ignore rule hides (a .gitignore that ignores
   * itself, say). A folder an ignore rule hides whole (node_modules/, say) isn't looked into.
   */
  readonly ignoredNamed: (root: string, names: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** git's index: each staged path → "<mode> <blob> <stage>", a conflicted path's stages joined with ",". */
  readonly index: (root: string) => Effect.Effect<Readonly<Record<string, string>>, GitFailed>
  /** The commit HEAD names, or none before the first commit. */
  readonly head: (root: string) => Effect.Effect<Option.Option<string>, GitFailed>
  /** Paths whose content differs between two commits; none stands for the empty tree before the first commit. */
  readonly treeDiff: (
    root: string,
    from: Option.Option<string>,
    to: Option.Option<string>
  ) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** The blob each path has in the commit's tree; a path the tree doesn't have is left out. */
  readonly treeBlobs: (
    root: string,
    commit: string,
    paths: ReadonlyArray<string>
  ) => Effect.Effect<Readonly<Record<string, string>>, GitFailed>
  /** A blob's content, by its id. */
  readonly blob: (root: string, id: string) => Effect.Effect<string, GitFailed>
  /** Tracked paths whose file differs from git's index (git diff). */
  readonly unstaged: (root: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** Paths whose entry in git's index differs from HEAD, or from the empty tree before the first commit (git diff --cached). */
  readonly staged: (root: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** The blob id each file would get if it were staged now (git hash-object, with the path's filters). */
  readonly hashObjects: (root: string, paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>, GitFailed>
  /** The file's content at ref, or none when the file does not exist there. */
  readonly show: (root: string, ref: string, path: string) => Effect.Effect<Option.Option<string>, GitFailed>
}>()("@standard/rules/platform/Git") {
  static readonly layer = Layer.effect(
    Git,
    Effect.gen(function*() {
      const process = yield* Process
      const exec = (root: string, args: ReadonlyArray<string>) =>
        process.run("git", args, root).pipe(
          Effect.mapError((error) => new GitFailed({ args, message: error.message }))
        )
      const git = (root: string, args: ReadonlyArray<string>) =>
        exec(root, args).pipe(
          Effect.flatMap((result) =>
            result.code === 0
              ? Effect.succeed(result.stdout)
              : Effect.fail(new GitFailed({ args, message: result.stderr.trim() }))
          )
        )
      const paths = (root: string, args: ReadonlyArray<string>) =>
        git(root, args).pipe(Effect.map((out) => out.split("\0").filter((path) => path.length > 0)))

      return Git.of({
        ...historyQueries({ exec, git, paths }),
        worktrees: worktreesOf(git),
        mergeBase: (root, ref) => git(root, ["merge-base", "HEAD", ref]).pipe(Effect.map((out) => out.trim())),
        hasCommit: (root, ref) => {
          const args = ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]
          return exec(root, args).pipe(
            Effect.flatMap((result) =>
              result.code === 0 || result.code === 1
                ? Effect.succeed(result.code === 0)
                : Effect.fail(new GitFailed({ args, message: result.stderr.trim() }))
            )
          )
        },
        changedFiles: (root, from) =>
          paths(root, ["diff", "--name-only", "-z", "--relative", "--find-renames", "--diff-filter=d", from]),
        deletedFiles: (root, from) =>
          paths(root, ["diff", "--name-only", "-z", "--relative", "--find-renames", "--diff-filter=D", from]),
        untracked: (root) => paths(root, ["ls-files", "-z", "--others", "--exclude-standard"]),
        tracked: (root) => paths(root, ["ls-files", "-z"]),
        missing: (root) => paths(root, ["ls-files", "-z", "--deleted"]),
        trackedIgnored: (root, source) =>
          paths(root, [
            "ls-files",
            "-z",
            "--cached",
            "--ignored",
            source === "git" ? "--exclude-standard" : "--exclude-per-directory=.ignore"
          ]),
        locate: (cwd) =>
          git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "--show-prefix"]).pipe(
            Effect.map((out) => {
              const [toplevel = "", gitDir = "", commonDir = "", prefix] = out.split("\n")
              return { toplevel, gitDir, commonDir, prefix: prefixOf(prefix) }
            })
          ),
        ignoredUnder: (root, dir) =>
          paths(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", dir]),
        // --directory lists a folder hidden whole as one "dir/" entry instead of walking it, which is dropped.
        ignoredNamed: (root, names) =>
          paths(root, [
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "--",
            ...names.map((name) => `:(glob)**/${name}`)
          ]).pipe(Effect.map((found) => found.filter((path) => !path.endsWith("/")))),
        show: (root, ref, path) =>
          git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).pipe(
            Effect.andThen(exec(root, ["cat-file", "-e", `${ref}:./${path}`])),
            Effect.flatMap((probe) =>
              probe.code === 0
                ? git(root, ["show", `${ref}:./${path}`]).pipe(Effect.map(Option.some))
                : Effect.succeed(Option.none<string>())
            )
          )
      })
    })
  )
}

/**
 * The linked worktrees under root (Git.worktrees), as folders relative to root, innermost first. git gives their real
 * paths, so they are taken relative to root's real path, which git finds as its toplevel and its prefix in it.
 */
const relativeWorktrees = (root: string): Effect.Effect<ReadonlyArray<string>, GitFailed, Git> =>
  Effect.gen(function*() {
    const git = yield* Git
    const found = yield* git.worktrees(root)
    if (found.length === 0) {
      return []
    }
    const { prefix, toplevel } = yield* git.locate(root)
    return found.map((path) => relative(realFolder(toplevel, prefix), path))
  })

/** A folder registered as a linked worktree that holds a path the project tracks, and the first such path. */
export interface TrackedWorktree {
  readonly folder: string
  readonly path: string
}

/** The linked worktrees under a root, split by whether the project tracks a path in their folder (worktreeLayout). */
interface WorktreeLayout {
  /** Other checkouts of the project, relative to the root, innermost first: what everything leaves out. */
  readonly worktrees: ReadonlyArray<string>
  /** Folders registered as worktrees that hold a tracked path: still the project's, and check stops on them. */
  readonly holdingTracked: ReadonlyArray<TrackedWorktree>
}

/** folders split by whether tracked has a path in one (the folder itself, staged as an embedded repo, included). */
const splitWorktrees = (folders: ReadonlyArray<string>, tracked: ReadonlyArray<string>): WorktreeLayout => {
  const holdingTracked = folders.flatMap((folder) => {
    const path = tracked.find((file) => file === folder || isUnder(folder, file))
    return path === undefined ? [] : [{ folder, path }]
  })
  return { worktrees: folders.filter((folder) => !holdingTracked.some((held) => held.folder === folder)), holdingTracked }
}

/**
 * The linked worktrees under root (Git.worktrees), relative to it, split by whether the project tracks a path in their
 * folder (design R1, R3). A shell can register any folder as a worktree (git worktree add elsewhere, its .git moved in,
 * git worktree repair), so one that holds a tracked path stays the project's: only the rest are other checkouts.
 */
export const worktreeLayout = (root: string): Effect.Effect<WorktreeLayout, GitFailed, Git> =>
  Effect.gen(function*() {
    const folders = yield* relativeWorktrees(root)
    return folders.length === 0 ? { worktrees: [], holdingTracked: [] } : splitWorktrees(folders, yield* (yield* Git).tracked(root))
  })

/**
 * The linked worktrees under root that are other checkouts of the project, as folders relative to root, innermost
 * first: worktreeLayout's worktrees, so a folder holding a path the project tracks isn't one.
 */
export const worktreeFolders = (root: string): Effect.Effect<ReadonlyArray<string>, GitFailed, Git> =>
  worktreeLayout(root).pipe(Effect.map((layout) => layout.worktrees))

/** Whether a path relative to the root lies in one of folders (relative to the root too), or is one of them. */
export const inFolders = (folders: ReadonlyArray<string>) => (path: string): boolean =>
  folders.some((folder) => path === folder || isUnder(folder, path))

/**
 * Every file git sees under root that is in the working tree: tracked, or untracked and not ignored, each once. A
 * tracked file deleted without staging the deletion is left out: git still lists it, but no tool sees it. Untracked
 * paths inside a linked worktree under root are left out too: the worktree is another checkout, not part of the project.
 * A path the project tracks stays, even in a worktree's folder, and a folder holding one isn't left out at all.
 */
export const seenFiles = (root: string): Effect.Effect<ReadonlyArray<string>, GitFailed, Git> =>
  Effect.gen(function*() {
    const git = yield* Git
    const [tracked, untracked, missing, folders] = yield* Effect.all(
      [git.tracked(root), git.untracked(root), git.missing(root), relativeWorktrees(root)],
      { concurrency: 4 }
    )
    const gone = new Set(missing)
    const inWorktree = inFolders(splitWorktrees(folders, tracked).worktrees)
    return [...new Set([...tracked, ...untracked.filter((path) => !inWorktree(path))])].filter((file) => !gone.has(file))
  })
