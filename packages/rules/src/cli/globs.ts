import type { Finding } from "../findings/index.ts"
import type { WorkspaceFile } from "../pins/index.ts"
import type { Workspace } from "../spec/index.ts"

/**
 * A glob with its {a,b} groups expanded, innermost first (apps/{web,mobile} → apps/web, apps/mobile), or undefined when
 * a brace is unbalanced or a group has no comma: syntax the matcher doesn't support.
 */
const expandBraces = (glob: string): ReadonlyArray<string> | undefined => {
  const group = /\{([^{}]*)\}/u.exec(glob)
  if (group === null) {
    return /[{}]/u.test(glob) ? undefined : [glob]
  }
  const options = (group[1] ?? "").split(",")
  if (options.length < 2) {
    return undefined
  }
  const before = glob.slice(0, group.index)
  const after = glob.slice(group.index + group[0].length)
  const expanded = options.map((option) => expandBraces(`${before}${option}${after}`))
  return expanded.some((each) => each === undefined) ? undefined : expanded.flatMap((each) => each ?? [])
}

/**
 * Glob syntax the matcher reads: *, ? and ** (and {a,b}, expanded before this). Classes ([ab]), extglobs (@(a|b)),
 * escapes and a ! that isn't the leading exclusion are not, and pnpm would read them differently.
 */
const SUPPORTED_GLOB = /^[^[\]()|\\!{}]*$/u

/** One glob segment as a RegExp: * and ? match within the segment, never across a /. */
const segmentPattern = (segment: string): RegExp =>
  new RegExp(`^${segment.replaceAll(/[.+^$]/gu, String.raw`\$&`).replaceAll("*", ".*").replaceAll("?", ".")}$`, "u")

/** Whether a folder's segments match a pnpm packages glob's: ** matches any number of segments, none included. */
const matchesGlob = (glob: ReadonlyArray<string>, folder: ReadonlyArray<string>): boolean => {
  const [head, ...rest] = glob
  if (head === undefined) {
    return folder.length === 0
  }
  if (head === "**") {
    return Array.from({ length: folder.length + 1 }, (_, skip) => skip).some((skip) => matchesGlob(rest, folder.slice(skip)))
  }
  const [first, ...others] = folder
  return first !== undefined && segmentPattern(head).test(first) && matchesGlob(rest, others)
}

const globSegments = (glob: string): ReadonlyArray<string> =>
  glob.replace(/^\.\//u, "").replace(/\/+$/u, "").split("/")

/** Whether a folder matches the glob, given as globSegments. */
const matches = (folder: string) => (glob: ReadonlyArray<string>): boolean => matchesGlob(glob, folder.split("/"))

type Glob = Workspace["packages"][number]

/** A packages: glob as the matcher reads it, or undefined for syntax it doesn't support. */
interface Parsed {
  readonly negated: boolean
  readonly expanded: ReadonlyArray<string>
}

const parseGlob = ({ glob }: Glob): Parsed | undefined => {
  const negated = glob.startsWith("!")
  const expanded = expandBraces(negated ? glob.slice(1) : glob)
  return expanded?.every((each) => SUPPORTED_GLOB.test(each)) === true ? { negated, expanded } : undefined
}

/**
 * standard:unreadable-workspace as a warning, at a packages: glob the matcher doesn't support: pnpm reads the file, so
 * check doesn't fail on it, but no package root is exempt.
 */
const unsupportedGlob = (file: string, { glob, line }: Glob): Finding => ({
  engine: "standard",
  rule: "unreadable-workspace",
  file,
  line,
  severity: "warning",
  message: `check can't match this packages: glob (it reads *, ?, **, {a,b} and a leading !), so it exempts no package ` +
    `root's *.config.* files: ${glob}`,
  fix: "Write the glob with *, ?, **, {a,b} and a leading ! only, or leave the configs reported as unmapped."
})

/** The package roots and the findings for the globs check can't match. */
interface PackageRoots {
  readonly roots: ReadonlyArray<string>
  readonly findings: ReadonlyArray<Finding>
}

/**
 * The workspace packages' folders, relative to the root: each folder in git's file list that holds a package.json and
 * matches one of pnpm-workspace.yaml's packages: globs (as spec's reader reads them) and none of its ! exclusions,
 * {a,b} groups expanded. The root itself is left out (its tool configs are exempt anyway), and so is anything under
 * node_modules. A glob with syntax the matcher doesn't read gives no roots at all, since guessing could exempt a folder
 * pnpm doesn't treat as a package, and is named as a warning at its line. A packages: value check can't read is
 * reported by pins, and gives no globs here.
 */
export const packageRootsOf = (file: WorkspaceFile | undefined, seen: ReadonlyArray<string>): PackageRoots => {
  const globs = file === undefined ? [] : file.read.packages
  const unsupported = globs.filter((glob) => parseGlob(glob) === undefined)
  if (file === undefined || unsupported.length > 0) {
    return { roots: [], findings: file === undefined ? [] : unsupported.map((glob) => unsupportedGlob(file.file, glob)) }
  }
  const parsed = globs.flatMap((glob) => parseGlob(glob) ?? [])
  const include = parsed.filter((glob) => !glob.negated).flatMap((glob) => glob.expanded.map(globSegments))
  const exclude = parsed.filter((glob) => glob.negated).flatMap((glob) => glob.expanded.map(globSegments))
  const folders = seen.flatMap((path) =>
    path.endsWith("/package.json") && !path.split("/").includes("node_modules")
      ? [path.slice(0, -"/package.json".length)]
      : []
  )
  const roots = [...new Set(folders)]
    .filter((folder) => include.some(matches(folder)) && !exclude.some(matches(folder)))
    .sort()
  return { roots, findings: [] }
}
