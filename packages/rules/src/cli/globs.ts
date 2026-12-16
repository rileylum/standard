import type { Finding } from "../findings/index.ts"
import type { WorkspaceFile } from "../pins/index.ts"
import type { Workspace } from "../spec/index.ts"

/** The longest packages: glob check reads, in UTF-16 code units, a leading ! included: it bounds an expansion's size. */
const MAX_GLOB_LENGTH = 1024

/** The globs all of a file's packages: globs may expand to ({a,b} groups multiply), duplicates included. */
const MAX_EXPANSIONS = 8192

/**
 * How many globs a glob's {a,b} groups expand to, up to MAX_EXPANSIONS + 1, or -1 when a brace isn't balanced or a
 * group has no comma of its own (outside the groups it holds), which expandBraces can't read. One pass, with no
 * expansion, so a glob past the cap costs nothing to expand. Groups expand innermost first, so each group's text is
 * copied once for each option of each group inside it: the count is the product, over every group, of its options,
 * duplicates included.
 */
const expansionCount = (glob: string): number => {
  const commas: Array<number> = []
  let count = 1
  for (const char of glob) {
    if (char === "{") {
      commas.push(0)
    } else if (char === "," && commas.length > 0) {
      commas[commas.length - 1] = (commas.at(-1) ?? 0) + 1
    } else if (char === "}") {
      const options = (commas.pop() ?? 0) + 1
      if (options === 1) {
        return -1
      }
      count = Math.min(count * options, MAX_EXPANSIONS + 1)
    }
  }
  return commas.length === 0 ? count : -1
}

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
 * Glob syntax the matcher reads: *, ? and **, and {a,b}, which is expanded. Classes ([ab]), extglobs (@(a|b)), escapes
 * and a ! that isn't the leading exclusion are not, and pnpm would read them differently. Checked on the glob before
 * it is expanded, its braces left to expansionCount: each character of it besides its braces and their commas is in
 * some expansion, so it refuses the globs main's check of each expansion refused.
 */
const SUPPORTED_GLOB = /^[^[\]()|\\!]*$/u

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

/** Why check takes no roots from a file: a glob it can't read, or one past a cap. */
type Refusal = "unsupported" | "too long" | "too many expansions"

/** A packages: glob as the matcher reads it, or why it is refused. */
type Parsed =
  | { readonly from: Glob; readonly negated: boolean; readonly expanded: ReadonlyArray<string> }
  | { readonly from: Glob; readonly refusal: Refusal }

/** One glob parsed, and how much of the file's expansion cap it uses. */
interface GlobRead {
  readonly parsed: Parsed
  readonly uses: number
}

/** What a glob's text alone decides: a refusal for its syntax or its length, or else how many globs it expands to. */
type Checked = { readonly refusal: Exclude<Refusal, "too many expansions"> } | { readonly count: number }

/**
 * The syntax is checked first, in one pass with no expansion, so a glob main refused gets main's warning whatever its
 * length; then the length cap; then its expansions are counted.
 */
const checked = (glob: string): Checked => {
  const body = glob.startsWith("!") ? glob.slice(1) : glob
  const count = expansionCount(body)
  if (count === -1 || !SUPPORTED_GLOB.test(body)) {
    return { refusal: "unsupported" }
  }
  return glob.length > MAX_GLOB_LENGTH ? { refusal: "too long" } : { count }
}

/**
 * One glob, given what its text decides: refused for its syntax or length, it counts 1; otherwise it counts its
 * expansions, and is expanded (once) only if they fit in the room left.
 */
const parseGlob = (from: Glob, check: Checked, room: number): GlobRead => {
  if ("refusal" in check) {
    return { parsed: { from, refusal: check.refusal }, uses: 1 }
  }
  const negated = from.glob.startsWith("!")
  const expanded = check.count > room ? undefined : expandBraces(negated ? from.glob.slice(1) : from.glob)
  return {
    parsed: expanded === undefined ? { from, refusal: "too many expansions" } : { from, negated, expanded },
    uses: check.count
  }
}

/**
 * Every glob of the file, parsed once, in order. The glob whose count takes the file's running total past
 * MAX_EXPANSIONS is refused as too many expansions, and so is each later one (the total is past by then), unless it is
 * refused as unsupported or too long first; the globs before it keep their expansions. A glob's text is checked once
 * per value, since YAML aliases can name one long glob thousands of times; each occurrence is still charged to the
 * cap and gets its own warning.
 */
const parseGlobs = (globs: ReadonlyArray<Glob>): ReadonlyArray<Parsed> => {
  const checks = new Map<string, Checked>()
  let used = 0
  return globs.map((glob) => {
    const check = checks.get(glob.glob) ?? checked(glob.glob)
    checks.set(glob.glob, check)
    const { parsed, uses } = parseGlob(glob, check, MAX_EXPANSIONS - used)
    used += uses
    return parsed
  })
}

/** How much of a glob a cap's warning echoes, in UTF-16 code units: a glob past it is cut, with how much more it holds. */
const ECHO = 120

const echoed = (glob: string): string => {
  if (glob.length <= ECHO) {
    return glob
  }
  const cut = /[\uD800-\uDBFF]/u.test(glob.charAt(ECHO - 1)) ? ECHO - 1 : ECHO
  return `${glob.slice(0, cut)}… (${glob.length - cut} more UTF-16 code units)`
}

/** The fix for a glob past a cap. An unsupported glob keeps main's own. */
const CAP_FIX = "Write the glob with *, ?, **, {a,b} and a leading ! only, keep each glob to at most 1 024 characters and " +
  "the file's expansions to at most 8 192, or leave the configs reported as unmapped. Until then, the " +
  "standard:unmapped-file errors for configs at a package's root come from this warning."

const EXEMPTS = "so it exempts no package root's *.config.* files"

/** A warning's words. */
interface Said {
  readonly message: string
  readonly fix: string
}

/** Each reason's message and fix: unsupported's are main's, byte for byte, and echo the glob whole. */
const said = (refusal: Refusal, glob: string): Said => {
  switch (refusal) {
    case "unsupported":
      return {
        message: `check can't match this packages: glob (it reads *, ?, **, {a,b} and a leading !), so it exempts no ` +
          `package root's *.config.* files: ${glob}`,
        fix: "Write the glob with *, ?, **, {a,b} and a leading ! only, or leave the configs reported as unmapped."
      }
    case "too long":
      return {
        message: `this packages: glob is longer than check reads (1 024 UTF-16 code units), ${EXEMPTS}: ${echoed(glob)}`,
        fix: CAP_FIX
      }
    case "too many expansions":
      return {
        message: `the file's packages: globs expand to more than check reads (8 192 globs in all, counting each {a,b} ` +
          `group's options multiplied out), and this one takes it past, ${EXEMPTS}: ${echoed(glob)}`,
        fix: CAP_FIX
      }
  }
}

/**
 * standard:unreadable-workspace as a warning, at a packages: glob check refuses: pnpm reads the file, so check doesn't
 * fail on it, but no package root is exempt.
 */
const refusedGlob = (file: string, { glob, line }: Glob, refusal: Refusal): Finding => ({
  engine: "standard",
  rule: "unreadable-workspace",
  file,
  line,
  severity: "warning",
  ...said(refusal, glob)
})

/** The package roots and the findings for the globs check refuses. */
interface PackageRoots {
  readonly roots: ReadonlyArray<string>
  readonly findings: ReadonlyArray<Finding>
}

/**
 * The workspace packages' folders, relative to the root: each folder in git's file list that holds a package.json and
 * matches one of pnpm-workspace.yaml's packages: globs (as spec's reader reads them) and none of its ! exclusions,
 * {a,b} groups expanded. The root itself is left out (its tool configs are exempt anyway), and so is anything under
 * node_modules. A glob with syntax the matcher doesn't read, or past a cap, gives no roots at all, since guessing could
 * exempt a folder pnpm doesn't treat as a package, and is named as a warning at its line. A packages: value check can't read is
 * reported by pins, and gives no globs here.
 */
export const packageRootsOf = (file: WorkspaceFile | undefined, seen: ReadonlyArray<string>): PackageRoots => {
  if (file === undefined) {
    return { roots: [], findings: [] }
  }
  const parsed = parseGlobs(file.read.packages)
  const refused = parsed.flatMap((glob) => "refusal" in glob ? [refusedGlob(file.file, glob.from, glob.refusal)] : [])
  if (refused.length > 0) {
    return { roots: [], findings: refused }
  }
  const read = parsed.flatMap((glob) => "refusal" in glob ? [] : [glob])
  const include = read.filter((glob) => !glob.negated).flatMap((glob) => glob.expanded.map(globSegments))
  const exclude = read.filter((glob) => glob.negated).flatMap((glob) => glob.expanded.map(globSegments))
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
