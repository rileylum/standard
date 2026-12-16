import { describe, expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import type { Finding } from "../findings/index.ts"
import { workspaceFile } from "../pins/index.ts"
import type { WorkspaceFile } from "../pins/index.ts"
import type { Workspace } from "../spec/index.ts"
import { packageRootsOf } from "./index.ts"

/**
 * packageRootsOf on its own: a pnpm-workspace.yaml read by pins' reader, and git's file list as package.json paths.
 * Expected messages are written out from the design (v3.2), not taken from the code.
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
const UNSUPPORTED = "check can't match this packages: glob (it reads *, ?, **, {a,b} and a leading !), so it exempts no " +
  "package root's *.config.* files: "
const MAIN_FIX = "Write the glob with *, ?, **, {a,b} and a leading ! only, or leave the configs reported as unmapped."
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

  it("13 groups (8 192 expansions) alone → accepted, the same roots as main's", () => {
    const folders = ["apps/aaaaaaaaaaaaa", "apps/abababababab", "apps/bbbbbbbbbbbbb", "apps/c"]
    const found = rootsOf([grouped(13)], folders)
    expect(found).toEqual({ roots: ["apps/aaaaaaaaaaaaa", "apps/bbbbbbbbbbbbb"], findings: [] })
    expect(found).toEqual(mainPackageRootsOf(fileOf([grouped(13)]), seenOf(folders)))
  })

  it("13 groups and then a plain glob → the plain glob is refused, since it takes the file past", () => {
    expect(rootsOf([grouped(13), "packages/*"], ["apps/aaaaaaaaaaaaa", "packages/x"])).toEqual({
      roots: [],
      findings: [warning(3, `${TOO_MANY}packages/*`, CAP_FIX)]
    })
  })

  it("8 193 plain globs → the 8 193rd is refused, and the message doesn't tell it to use fewer groups", () => {
    const globs = Array.from({ length: 8193 }, (_, index) => `p/${index}`)
    const found = rootsOf(globs, ["p/0"])
    expect(found).toEqual({ roots: [], findings: [warning(8194, `${TOO_MANY}p/8192`, CAP_FIX)] })
    expect(found.findings[0]?.message).not.toMatch(/fewer/u)
  })

  it("8 192 plain globs → all read", () => {
    const globs = Array.from({ length: 8192 }, (_, index) => `p/${index}`)
    expect(rootsOf(globs, ["p/0", "p/8191", "p/8192"])).toEqual({ roots: ["p/0", "p/8191"], findings: [] })
  })
})

describe("packageRootsOf: the length cap", () => {
  it("a 1 024-unit glob → accepted", () => {
    const glob = `p/${"a".repeat(1022)}`
    expect(rootsOf([glob], [glob])).toEqual({ roots: [glob], findings: [] })
  })

  it("a 1 025-unit glob → \"too long\", echoed to 120 units with the rest counted", () => {
    const glob = `p/${"a".repeat(1023)}`
    expect(rootsOf([glob], [glob])).toEqual({
      roots: [],
      findings: [warning(2, `${TOO_LONG}p/${"a".repeat(118)}… (905 more UTF-16 code units)`, CAP_FIX)]
    })
  })

  it("an emoji at the cut → cut at 119, so no pair is split", () => {
    const glob = `${"a".repeat(119)}${"😀".repeat(453)}`
    expect(glob).toHaveLength(1025)
    const message = rootsOf([glob], []).findings[0]?.message
    expect(message).toBe(`${TOO_LONG}${"a".repeat(119)}… (906 more UTF-16 code units)`)
  })

  it("a too-long glob counts 1 toward the expansion cap, and a leading ! counts toward its length", () => {
    const long = `!${"a".repeat(1024)}`
    expect(rootsOf([long, grouped(13)], []).findings).toEqual([
      warning(2, `${TOO_LONG}!${"a".repeat(119)}… (905 more UTF-16 code units)`, CAP_FIX),
      warning(3, TOO_MANY + grouped(13), CAP_FIX)
    ])
  })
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

describe("packageRootsOf: unsupported globs, as on main", () => {
  it("apps/[w]eb, apps/{web, apps/{web} and a!b → main's message and fix, one warning each", () => {
    const globs = ["apps/[w]eb", "apps/{web", "apps/{web}", "a!b"]
    const found = rootsOf(globs, ["apps/web"])
    expect(found).toEqual({
      roots: [],
      findings: globs.map((glob, index) => warning(index + 2, UNSUPPORTED + glob, MAIN_FIX))
    })
    expect(found).toEqual(mainPackageRootsOf(fileOf(globs), seenOf(["apps/web"])))
  })

  it("past the expansion cap, a later unsupported glob keeps main's warning", () => {
    expect(rootsOf([grouped(13), "apps/[w]eb", "p/*"], []).findings).toEqual([
      warning(3, `${UNSUPPORTED}apps/[w]eb`, MAIN_FIX),
      warning(4, `${TOO_MANY}p/*`, CAP_FIX)
    ])
  })

  it("an unsupported glob 2 000 units long → main's warning, echoed whole: the syntax is checked first", () => {
    const glob = `[${"a".repeat(1999)}`
    const found = rootsOf([glob], [])
    expect(found).toEqual({ roots: [], findings: [warning(2, UNSUPPORTED + glob, MAIN_FIX)] })
    expect(found).toEqual(mainPackageRootsOf(fileOf([glob]), []))
  })

  it("an unsupported glob counts 1 toward the expansion cap: 13 groups after it take the file past", () => {
    expect(rootsOf(["apps/[w]eb", grouped(13)], []).findings).toEqual([
      warning(2, `${UNSUPPORTED}apps/[w]eb`, MAIN_FIX),
      warning(3, TOO_MANY + grouped(13), CAP_FIX)
    ])
  })
})

describe("packageRootsOf: the rule's doc", () => {
  it("gives the cap warnings' fix word for word", () => {
    const doc = readFileSync(new URL("../../docs/rules/standard/unreadable-workspace.md", import.meta.url), "utf8")
    expect(doc.replaceAll("`", "").replaceAll(/\s+/gu, " ")).toContain(`carry their own fix: ${CAP_FIX}`)
  })
})

/** A small seeded generator (mulberry32), so the cases are the same on every run. */
const random = (seed: number) => {
  let state = seed
  return (below: number): number => {
    state = (state + 0x6D_2B_79_F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * below)
  }
}

type Next = (below: number) => number

const pick = (next: Next, pieces: ReadonlyArray<string>) => pieces[next(pieces.length)] ?? ""

const word = (next: Next, alphabet: ReadonlyArray<string>, least: number, most: number) =>
  Array.from({ length: least + next(most - least + 1) }, () => pick(next, alphabet)).join("")

/** v2's oracle shapes, without its dot and astral cases, and with the syntax main refuses now and then. */
const NAME_ALPHABET = ["a", "b", "é"]
const PIECE_ALPHABET = ["a", "b", "?", "é"]
const GLOB_SEGMENTS = ["**", "*", "a", "b", "a*", "?", "*b", "é*", "{a,b}", "{a,{b,*}}", "{**,a}", "{a,b}*", "{,a}"]
const REFUSED_SEGMENTS = ["[a]", "{a", "a}", "{a}", "a!", "@(a|b)", "{a{b,c}}", "}{a,b}"]
const FOLDER_SEGMENTS = ["a", "b", "ab", "ba", "é", "aa", "node_modules"]

const starred = (next: Next) =>
  Array.from({ length: 1 + next(4) }, () => `*${word(next, PIECE_ALPHABET, 0, 2)}`).join("") + word(next, NAME_ALPHABET, 0, 1)

const segmentOf = (next: Next) => {
  const roll = next(30)
  return roll === 0 ? pick(next, REFUSED_SEGMENTS) : roll < 8 ? starred(next) : pick(next, GLOB_SEGMENTS)
}

/** A glob after p/: 0 to 5 segments, and now and then a leading ! or ./ or a trailing /. */
const globOf = (next: Next) => {
  const segments = Array.from({ length: next(6) }, () => segmentOf(next))
  return `${next(5) === 0 ? "!" : ""}${next(8) === 0 ? "./" : ""}${["p", ...segments].join("/")}${next(8) === 0 ? "/" : ""}`
}

/** A folder after p: 0 to 6 names. */
const folderOf = (next: Next) =>
  ["p", ...Array.from({ length: next(7) }, () => next(3) === 0 ? word(next, NAME_ALPHABET, 1, 4) : pick(next, FOLDER_SEGMENTS))]
    .join("/")

/** 5 000 workspaces: 1 to 4 globs each, against 30 folders drawn from 300. */
const workspaces = () => {
  const next = random(20_261_216)
  const pool = [...new Set(Array.from({ length: 300 }, () => folderOf(next)))]
  return Array.from({ length: 5000 }, () => ({
    globs: Array.from({ length: 1 + next(4) }, () => globOf(next)),
    folders: Array.from({ length: 30 }, () => pick(next, pool))
  }))
}

describe("packageRootsOf: within the caps, main's roots and warnings (Gate 1 condition 1)", () => {
  it("for 5 000 generated workspaces, the roots and the unsupported warnings are main's", () => {
    const outcomes = workspaces().map(({ folders, globs }) => {
      const [file, seen] = [fileOf(globs), seenOf(folders)]
      return { globs, folders, found: packageRootsOf(file, seen), expected: mainPackageRootsOf(file, seen) }
    })
    expect(outcomes.filter(({ expected, found }) => JSON.stringify(found) !== JSON.stringify(expected)).slice(0, 3))
      .toEqual([])
    // The generator reaches both outcomes: refused files, and files with roots.
    expect(outcomes.filter(({ expected }) => expected.findings.length > 0).length).toBeGreaterThan(250)
    expect(outcomes.filter(({ expected }) => expected.roots.length > 0).length).toBeGreaterThan(1000)
  }, 60_000)

  it("no workspace file → no roots and no findings, as on main", () => {
    expect(packageRootsOf(undefined, ["p/package.json"])).toEqual({ roots: [], findings: [] })
  })
})

/*
 * The oracle: main's packageRootsOf (cli/pipeline.ts:177-286 at 99ddca1), copied byte for byte but for its name, so
 * the property above compares against the code before this change and not against check's own glob code.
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
