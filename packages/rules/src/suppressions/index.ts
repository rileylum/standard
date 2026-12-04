import { Effect } from "effect"
import type { Finding } from "../findings/index.ts"
import { Files, Git, seenFiles } from "../platform/index.ts"
import type { FileError, GitFailed } from "../platform/index.ts"
import { comments } from "./comments.ts"

/**
 * The suppression markers check refuses, one per engine's comment syntax. Built from parts so this file's own text
 * never holds a whole marker, in case a later edit moves one into a comment.
 */
const MARKERS: ReadonlyArray<string> = [
  ["oxlint", "disable"],
  ["eslint", "disable"],
  ["fallow", "ignore"],
  ["@expected", "unused"],
  ["@ts", "ignore"],
  ["@ts", "expect-error"],
  ["@ts", "nocheck"],
  ["@effect", "diagnostics"]
].map((parts) => parts.join("-"))

/** The extensions scanned: every JS and TS source kind. */
const EXTENSIONS: ReadonlyArray<string> = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]

const escape = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
/** A marker, with any suffix such as -line, -next-line or -file, not part of a longer word. */
const MARKER = new RegExp(`(?<![\\w@-])(${MARKERS.map(escape).join("|")})(?:-[\\w-]+)?(?![\\w])`)

const FIX = "Remove the comment and fix the finding it hides. If the rule is baselinable, baseline it instead " +
  "with the ADR that says why (check --save-baseline --rule <id> --adr docs/adr/<name>.md); if the rule is wrong for this code, change the " +
  "rule in the standard."

const position = (source: string, index: number) => {
  const before = source.slice(0, index)
  const lineStart = before.lastIndexOf("\n") + 1
  return { line: before.split("\n").length, col: index - lineStart + 1 }
}

/** One standard:inline-suppression per comment that holds a marker, at the marker's line and column. */
export const scanText = (file: string, source: string): ReadonlyArray<Finding> =>
  comments(source).flatMap((comment): ReadonlyArray<Finding> => {
    const match = MARKER.exec(comment.text)
    if (match === null) {
      return []
    }
    const { line, col } = position(source, comment.start + match.index)
    return [{
      engine: "standard",
      rule: "inline-suppression",
      file,
      line,
      col,
      severity: "error",
      message: `${match[0]} suppresses a finding inline; the standard allows no inline suppressions.`,
      fix: FIX
    }]
  })

const scanned = (path: string): boolean =>
  EXTENSIONS.some((extension) => path.endsWith(extension)) && !path.split("/").includes("node_modules")

const UNSUPPORTED = /\.[jt]sx$/u

/**
 * One standard:unsupported-file per .tsx or .jsx file among paths (outside node_modules): this version of the
 * standard doesn't check TSX/JSX (R8), so such a file fails loudly rather than passing half-checked.
 */
export const unsupportedFiles = (paths: ReadonlyArray<string>): ReadonlyArray<Finding> =>
  paths
    .filter((path) => UNSUPPORTED.test(path) && !path.split("/").includes("node_modules"))
    .sort()
    .map((file) => ({
      engine: "standard",
      rule: "unsupported-file",
      file,
      severity: "error",
      message: `${file} is TSX/JSX, which this version of the standard doesn't check.`
    }))

/** What matched an ignored file, as its finding names it. */
const IGNORED_BY = {
  git: "a git ignore rule (.gitignore, .git/info/exclude or the global excludes file)",
  ignore: "a .ignore file"
} as const

/**
 * One standard:ignored-file per tracked file that an ignore rule matches (R16), whole tree, also under --affected.
 * fallow walks the tree through .gitignore and .ignore and has no flag to stop it, so such a file is committed but
 * unchecked: a forbidden import or a module cycle in it would go unreported.
 */
export const ignoredFiles = (root: string): Effect.Effect<ReadonlyArray<Finding>, GitFailed, Git> =>
  Effect.gen(function*() {
    const git = yield* Git
    const [byGit, byIgnore] = yield* Effect.all(
      [git.trackedIgnored(root, "git"), git.trackedIgnored(root, ".ignore")],
      { concurrency: 2 }
    )
    const gitMatched = new Set(byGit)
    return [...new Set([...byGit, ...byIgnore])].sort().map((file): Finding => ({
      engine: "standard",
      rule: "ignored-file",
      file,
      severity: "error",
      message: `${file} is committed, but ${gitMatched.has(file) ? IGNORED_BY.git : IGNORED_BY.ignore} matches it, so ` +
        "fallow doesn't see it: its imports aren't checked against standard.json, and its unused code isn't reported."
    }))
  })

/**
 * Scans every JS/TS file git sees under the root (tracked, or untracked and not ignored) for suppression comments.
 * Always the whole tree, also under --affected: the scan is cheap, and a suppression anywhere hides a finding.
 */
export const scan = (root: string): Effect.Effect<ReadonlyArray<Finding>, GitFailed | FileError, Git | Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    const paths = (yield* seenFiles(root)).filter(scanned).sort()
    const found = yield* Effect.forEach(paths, (path) =>
      Effect.gen(function*() {
        if (!(yield* files.exists(`${root}/${path}`))) {
          return []
        }
        return scanText(path, yield* files.read(`${root}/${path}`))
      }), { concurrency: 16 })
    return found.flat()
  })
