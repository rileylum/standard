import { Effect } from "effect"
import { mergeBaseOf } from "../affected/index.ts"
import { Git, Process } from "../platform/index.ts"
import { MutantsFailed } from "./model.ts"
import type { ChangedFile, LineRange } from "./model.ts"
import { oneLine } from "./text.ts"

/** What a branch changed: the files its commits since the base touched, with their new lines, and what isn't committed. */
interface Changes {
  /** The merge-base of HEAD and --base. */
  readonly base: string
  readonly files: ReadonlyArray<ChangedFile>
  /**
   * The `-U0` patch of each changed file that isn't test support, one after another: fallow's --diff-file, so that it
   * makes no mutant in a test or a test helper, which would take a place of --max (review v4-5).
   */
  readonly patch: string
  readonly uncommitted: ReadonlyArray<string>
}

/** JavaScript and TypeScript, JSX included: the extensions of vitest's default include, ?(c|m)[jt]s?(x). */
const SOURCE = /\.[cm]?[jt]sx?$/u
const TEST_SUPPORT = /\.(?:test|spec)\.[^/]*$|\.d\.ts$|(?:^|\/)(?:tests?|testing|fixtures|dist|node_modules)\//u

/** Whether the path is code whose changes are mutated: not a test, a declaration file, or in a folder that serves tests. */
export const isSource = (path: string): boolean => SOURCE.test(path) && !TEST_SUPPORT.test(path)

/**
 * Whether the path is a test or serves tests: a *.test.* or *.spec.* file, a declaration file, or a file under test/,
 * tests/, testing/, fixtures/, dist/ or node_modules/. Whatever its extension: fallow mutates .vue, .svelte and .astro
 * files too, which aren't source here but aren't tests either.
 */
export const isTestSupport = (path: string): boolean => TEST_SUPPORT.test(path)

/** Whether the path can be a test file: code isSource leaves out. vitest's own configuration decides which of them are. */
export const isTestCode = (path: string): boolean => SOURCE.test(path) && TEST_SUPPORT.test(path)

/**
 * git diff as mutants reads it, whatever the user's git config says: paths taken as they are, not as patterns; added,
 * changed and renamed files; a renamed file's own changes, not all its lines; and the a/ and b/ prefixes fallow's
 * --diff-file reads paths with, which diff.noprefix or diff.mnemonicPrefix would change.
 */
const DIFF = [
  "--literal-pathspecs",
  "diff",
  "--find-renames",
  "--diff-filter=AMRT",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--src-prefix=a/",
  "--dst-prefix=b/"
]

/** A regular file in `--raw -z` output: ":<mode> <mode> <blob> <blob> <status>", a rename's old path, and its path. */
const RAW = /:\d+ 100\d+ \w+ \w+ (?:R\d+\0([^\0]+)|[AMT])\0([^\0]+)\0/gu

/** Each changed file's path, and the paths its own diff needs: git finds a rename only when it's given both. */
const changedPaths = (raw: string) =>
  [...raw.matchAll(RAW)].map(([, from, path = ""]) => ({ path, paths: from === undefined ? [path] : [from, path] }))

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/u

/** The lines a `-U0` patch adds, from its hunk headers; a hunk that only deletes adds none. */
const addedLines = (patch: string): ReadonlyArray<LineRange> =>
  patch.split("\n").flatMap((line) => {
    const [, first, count = "1"] = HUNK.exec(line) ?? []
    return first === undefined || count === "0" ? [] : [[Number(first), Number(first) + Number(count) - 1] as const]
  })

/** The patch with a line end after its last line, so that patches put one after another stay a unified diff. */
const endLine = (patch: string): string => patch === "" || patch.endsWith("\n") ? patch : `${patch}\n`

const diff = Effect.fnUntraced(function*(root: string, args: ReadonlyArray<string>) {
  const result = yield* (yield* Process).run("git", [...DIFF, ...args], root)
  return result.code === 0 ? result.stdout : yield* new MutantsFailed({ message: `git diff failed: ${result.stderr}` })
})

const baseNotFound = (base: string) => ({ message }: { readonly message: string }) => {
  const named = base.startsWith("origin/") ? base : `${base} (or origin/${base})`
  return new MutantsFailed({
    message: `base not found: HEAD and ${named} have no merge-base here (${message === "" ? "they share no commit" : oneLine(message)}). ` +
      "Pass --base with a branch, tag or commit this clone has (git branch -a lists them), or fetch more history into a shallow clone"
  })
}

/**
 * What changed in root (the git toplevel) between its merge-base with base and head, HEAD's commit. With no local base
 * but an origin/<base>, as in a CI checkout of a pull request, it counts from origin/<base>, as check does.
 */
export const changed = Effect.fnUntraced(function*(root: string, base: string, head: string) {
  const git = yield* Git
  const mergeBase = yield* mergeBaseOf(root, base).pipe(Effect.mapError(baseNotFound(base)))
  const paths = changedPaths(yield* diff(root, ["--raw", "-z", mergeBase, head]))
  const patches = yield* Effect.forEach(paths, ({ path, paths: both }) =>
    diff(root, ["--unified=0", "--inter-hunk-context=0", mergeBase, head, "--", ...both]).pipe(
      Effect.map((patch) => ({ path, patch }))
    ), { concurrency: 8 })
  const files = patches.map(({ patch, path }): ChangedFile => ({ path, ranges: addedLines(patch) }))
  const dirty = yield* Effect.all([git.staged(root), git.unstaged(root), git.untracked(root)], { concurrency: 3 })
  const changes: Changes = {
    base: mergeBase,
    files,
    patch: patches.filter(({ path }) => !isTestSupport(path)).map(({ patch }) => endLine(patch)).join(""),
    uncommitted: [...new Set(dirty.flat())].sort()
  }
  return changes
}, Effect.catchTag(["GitFailed", "ProcessFailed"], (error) => Effect.fail(new MutantsFailed({ message: `git failed: ${error.message}` }))))
