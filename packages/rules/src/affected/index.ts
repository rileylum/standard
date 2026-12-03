import { Effect, Schema } from "effect"
import { Git } from "../platform/index.ts"
import type { GitFailed } from "../platform/index.ts"

/** check --affected was run outside a git work tree, so there is no merge-base to diff against. */
export class NotAGitRepo extends Schema.TaggedError<NotAGitRepo>()("NotAGitRepo", {
  root: Schema.String,
  message: Schema.String
}) {}

/** What --affected narrows to: changed paths relative to the root, and the merge-base commit they're measured from. */
interface Affected {
  readonly files: ReadonlyArray<string>
  /** Paths deleted since the merge-base. A deletion changes no remaining file, but can change the verdict on them. */
  readonly deleted: ReadonlyArray<string>
  /** The merge-base commit; fallow's --changed-since gets this. */
  readonly baseRef: string
}

const notARepo = /not a git repository/i

/** A git failure as NotAGitRepo when git says the root isn't in a work tree; any other failure as it is. */
export const asNotAGitRepo = (root: string) => (error: GitFailed): NotAGitRepo | GitFailed =>
  notARepo.test(error.message) ? new NotAGitRepo({ root, message: error.message }) : error

/**
 * The merge-base of HEAD and base. When this clone has no base but has origin/<base>, as in a CI checkout of a pull
 * request (the remote's main, no local main), it measures from origin/<base> instead.
 */
export const mergeBaseOf = (root: string, base: string): Effect.Effect<string, GitFailed, Git> =>
  Effect.gen(function*() {
    const git = yield* Git
    const remote = `origin/${base}`
    const useRemote = !base.startsWith("origin/") && !(yield* git.hasCommit(root, base)) && (yield* git.hasCommit(root, remote))
    return yield* git.mergeBase(root, useRemote ? remote : base)
  })

/**
 * The files changed since the merge-base of HEAD and base (see mergeBaseOf), plus untracked files git doesn't ignore:
 * sorted, without duplicates. Deleted paths are listed apart, in deleted, and a rename counts as its new path.
 */
export const changedFiles = (
  root: string,
  base = "main"
): Effect.Effect<Affected, NotAGitRepo | GitFailed, Git> =>
  Effect.gen(function*() {
    const git = yield* Git
    const baseRef = yield* mergeBaseOf(root, base).pipe(Effect.mapError(asNotAGitRepo(root)))
    const [changed, deleted, untracked] = yield* Effect.all(
      [git.changedFiles(root, baseRef), git.deletedFiles(root, baseRef), git.untracked(root)],
      { concurrency: 3 }
    )
    return { files: [...new Set([...changed, ...untracked])].sort(), deleted: [...deleted].sort(), baseRef }
  })
