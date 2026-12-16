import { describe, expect, it } from "@effect/vitest"
import type { Finding } from "../findings/index.ts"
import { workspaceFile } from "../pins/index.ts"
import type { WorkspaceFile } from "../pins/index.ts"
import type { Workspace } from "../spec/index.ts"
import { packageRootsOf } from "./index.ts"

/**
 * packageRootsOf's timed rows, moved here unchanged from globs.test.ts. They run by themselves, in the vitest project
 * speed (pnpm test:speed): beside the other unit tests, the time they take grows with the suite and with the machine's
 * load. The helpers and main's oracle are copies of globs.test.ts's, since a test reaches only cli's index.ts.
 */

/** A pnpm-workspace.yaml whose packages: list holds these globs, one per line from line 2. */
const fileOf = (globs: ReadonlyArray<string>): WorkspaceFile =>
  workspaceFile("pnpm-workspace.yaml", `packages:\n${globs.map((glob) => `  - ${JSON.stringify(glob)}\n`).join("")}`)

/** git's file list for these folders, each holding a package.json. */
const seenOf = (folders: ReadonlyArray<string>) => folders.map((folder) => `${folder}/package.json`)

const rootsOf = (globs: ReadonlyArray<string>, folders: ReadonlyArray<string>) =>
  packageRootsOf(fileOf(globs), seenOf(folders))

/** k {a,b} groups after apps/: 2^k expansions. */
const grouped = (k: number) => `apps/${"{a,b}".repeat(k)}`

const EXEMPTS = "so it exempts no package root's *.config.* files: "
const TOO_MANY = "the file's packages: globs expand to more than check reads (8 192 globs in all, counting each {a,b} " +
  "group's options multiplied out), and this one takes it past, " + EXEMPTS
const TOO_LONG = "this packages: glob is longer than check reads (1 024 UTF-16 code units), " + EXEMPTS

const CAP_FIX = "Write the glob with *, ?, **, {a,b} and a leading ! only, keep each glob to at most 1 024 characters and " +
  "the file's expansions to at most 8 192, or leave the configs reported as unmapped. Until then, the " +
  "standard:unmapped-file errors for configs at a package's root come from this warning."

/** A warning as the rows expect it. */
const warning = (line: number, message: string, fix: string): Finding => ({
  engine: "standard",
  rule: "unreadable-workspace",
  file: "pnpm-workspace.yaml",
  line,
  severity: "warning",
  message,
  fix
})

/** Runs f and gives its result with the milliseconds it took. */
const timed = <A>(f: () => A): readonly [A, number] => {
  const start = performance.now()
  const result = f()
  return [result, performance.now() - start]
}

describe("packageRootsOf: the expansion cap", () => {
  // 40 groups make a 205-unit glob, echoed to its first 120: apps/ and 23 groups.
  const echoes = [[22, grouped(22)], [40, `${grouped(23)}… (85 more UTF-16 code units)`]] as const
  for (const [k, echo] of echoes) {
    it(`${k} {a,b} groups → one "too many expansions" warning at the glob's line, no roots, without expanding them`, () => {
      const [found, ms] = timed(() => rootsOf(["packages/*", grouped(k)], ["packages/x", "apps/a"]))
      expect(found).toEqual({ roots: [], findings: [warning(3, TOO_MANY + echo, CAP_FIX)] })
      // Generous: it finishes in milliseconds; 2^k work would take seconds, or abort node.
      expect(ms).toBeLessThan(2000)
    })
  }
})

describe("packageRootsOf: a glob named again through YAML aliases", () => {
  it("one 200 000-unit anchored glob and 6 500 *g → a warning per occurrence, faster than main", () => {
    const file = workspaceFile("pnpm-workspace.yaml", `packages:\n  - &g "${"a".repeat(200_000)}"\n${"  - *g\n".repeat(6500)}`)
    const [found, ms] = timed(() => packageRootsOf(file, []))
    const [expected, mainMs] = timed(() => mainPackageRootsOf(file, []))
    // Each occurrence is charged to the expansion cap and named, at the anchor's line (the reader's line for an alias).
    const tooLong = warning(2, `${TOO_LONG}${"a".repeat(120)}… (199880 more UTF-16 code units)`, CAP_FIX)
    expect(found).toEqual({ roots: [], findings: Array.from({ length: 6501 }, () => tooLong) })
    expect(found.roots).toEqual(expected.roots)
    expect(ms).toBeLessThan(mainMs)
  }, 60_000)
})

/*
 * The oracle: main's packageRootsOf (cli/pipeline.ts:177-286 at 99ddca1), copied byte for byte but for its name, so
 * the alias row above compares against the code before this change and not against check's own glob code.
 */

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
const mainPackageRootsOf = (file: WorkspaceFile | undefined, seen: ReadonlyArray<string>): PackageRoots => {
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
