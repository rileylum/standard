import { Effect } from "effect"
import type { Finding } from "../findings/index.ts"
import { Files, Git } from "../platform/index.ts"
import type { FileError, GitFailed } from "../platform/index.ts"
import { comments } from "./comments.ts"

/**
 * The suppression markers check refuses, one per engine's comment syntax. Built from parts so this file's own text
 * never holds a whole marker, in case a later edit moves one into a comment.
 */
export const MARKERS: ReadonlyArray<string> = [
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
export const EXTENSIONS: ReadonlyArray<string> = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]

const escape = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
/** A marker, with any suffix such as -line, -next-line or -file, not part of a longer word. */
const MARKER = new RegExp(`(?<![\\w@-])(${MARKERS.map(escape).join("|")})(?:-[\\w-]+)?(?![\\w])`)

const FIX = "Remove the comment and fix the finding it hides. If the rule is baselinable, baseline it instead " +
  "(check --save-baseline --rule <id>) and record why in an ADR; if the rule is wrong for this code, change the " +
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

/**
 * Scans every JS/TS file git sees under the root (tracked, or untracked and not ignored) for suppression comments.
 * Always the whole tree, also under --affected: the scan is cheap, and a suppression anywhere hides a finding.
 */
export const scan = (root: string): Effect.Effect<ReadonlyArray<Finding>, GitFailed | FileError, Git | Files> =>
  Effect.gen(function*() {
    const git = yield* Git
    const files = yield* Files
    const [tracked, untracked] = yield* Effect.all([git.tracked(root), git.untracked(root)], { concurrency: 2 })
    const paths = [...new Set([...tracked, ...untracked])].filter(scanned).sort()
    const found = yield* Effect.forEach(paths, (path) =>
      Effect.gen(function*() {
        if (!(yield* files.exists(`${root}/${path}`))) {
          return []
        }
        return scanText(path, yield* files.read(`${root}/${path}`))
      }), { concurrency: 16 })
    return found.flat()
  })
