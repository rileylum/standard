import { Context, Effect, Layer, Option, Schema } from "effect"
import { Process } from "./process.ts"

export class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  args: Schema.Array(Schema.String),
  message: Schema.String
}) {}

/**
 * Which ignore rules a query applies: git's own (.gitignore files, .git/info/exclude and the global excludes file), or
 * .ignore files, which git doesn't read but tools that walk the tree (fallow among them) obey.
 */
type IgnoreSource = "git" | ".ignore"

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
  /** The absolute path of the working tree that holds cwd, from git rev-parse --show-toplevel. */
  readonly toplevel: (cwd: string) => Effect.Effect<string, GitFailed>
  /** Untracked files under dir (relative to root) that an ignore rule hides, each listed on its own. */
  readonly ignoredUnder: (root: string, dir: string) => Effect.Effect<ReadonlyArray<string>, GitFailed>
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
        toplevel: (cwd) => git(cwd, ["rev-parse", "--show-toplevel"]).pipe(Effect.map((out) => out.trim())),
        ignoredUnder: (root, dir) =>
          paths(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", dir]),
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
