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
  /** The working tree that holds cwd, and its git folders (a linked worktree's own and the shared one), all absolute. */
  readonly locate: (
    cwd: string
  ) => Effect.Effect<{ readonly toplevel: string; readonly gitDir: string; readonly commonDir: string }, GitFailed>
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
          git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"]).pipe(
            Effect.map((out) => {
              const [toplevel = "", gitDir = "", commonDir = ""] = out.split("\n")
              return { toplevel, gitDir, commonDir }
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
 * Every file git sees under root that is in the working tree: tracked, or untracked and not ignored, each once. A
 * tracked file deleted without staging the deletion is left out: git still lists it, but no tool sees it.
 */
export const seenFiles = (root: string): Effect.Effect<ReadonlyArray<string>, GitFailed, Git> =>
  Effect.gen(function*() {
    const git = yield* Git
    const [tracked, untracked, missing] = yield* Effect.all([git.tracked(root), git.untracked(root), git.missing(root)], {
      concurrency: 3
    })
    const gone = new Set(missing)
    return [...new Set([...tracked, ...untracked])].filter((file) => !gone.has(file))
  })
