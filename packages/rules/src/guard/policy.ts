import { matchesGlob } from "node:path"

/**
 * The policy (design 5.2), fixed in the package: which paths an edit may change, and what to do instead. Paths are
 * relative to the git root.
 *
 * - never: no one edits it by hand, Owns or not.
 * - owned: only a session whose Owns lists it; with no Owns, the person is asked.
 * - create-free: anyone may create it; changing or deleting one that existed at the start is as owned.
 * - map: narrowing is always allowed; widening is as owned.
 * - free: with Owns, as owned; with no Owns, allowed.
 */
type Rule = "never" | "owned" | "create-free" | "map" | "free"

type ClassName =
  | "Generated"
  | "Baseline"
  | "Map"
  | "Config"
  | "Guard wiring"
  | "Tests"
  | "ADRs"
  | "Everything else"

export interface PolicyClass {
  readonly name: ClassName
  readonly globs: ReadonlyArray<string>
  readonly rule: Rule
  readonly message: string
}

/** Ends every Block message in a session with Owns, as medrengard's guard-owns did. */
export const STUCK_HINT = "If the slice really needs it, stop and write stuck.md."

export const OWNS_MESSAGE = "a slice's Owns is set by its design"

const generated = (globs: ReadonlyArray<string>, tool: string): PolicyClass => ({
  name: "Generated",
  globs,
  rule: "never",
  message: `it is generated: ${tool} regenerates it`
})

const EVERYTHING_ELSE: PolicyClass = {
  name: "Everything else",
  globs: ["**"],
  rule: "free",
  message: "it is not in this slice's Owns list: changing what a slice owns is a design change"
}

/** The classes in order; classify takes the first that matches. */
const POLICY: ReadonlyArray<PolicyClass> = [
  generated([".standard/fallow*.json"], "pnpm check"),
  generated(["pnpm-lock.yaml", "**/node_modules/**"], "pnpm install"),
  generated(["**/dist/**", "**/*.tsbuildinfo"], "pnpm build"),
  generated([".copier-answers.yml"], "copier update"),
  {
    name: "Baseline",
    globs: [".standard/baseline.json"],
    rule: "never",
    message: "the baseline changes only through pnpm exec check --save-baseline --rule <id> --adr docs/adr/<name>.md, " +
      "and growth fails check"
  },
  { name: "Map", globs: ["standard.json"], rule: "map", message: "widening the map is a design change" },
  {
    name: "Config",
    globs: [
      "**/package.json",
      "pnpm-workspace.yaml",
      "**/tsconfig*.json",
      "**/*.config.{ts,mts,js,mjs,cjs}",
      ".gitignore"
    ],
    rule: "owned",
    message: "config is part of the standard's gate"
  },
  {
    name: "Guard wiring",
    globs: [".claude/**", ".codex/**", "AGENTS.md", "CLAUDE.md"],
    rule: "owned",
    message: "the guard's own wiring"
  },
  {
    name: "Tests",
    globs: ["**/*.test.ts", "**/testing/**", "**/fixtures/**", "test/**"],
    rule: "create-free",
    message: "a failing test is the signal: fix the code"
  },
  {
    name: "ADRs",
    globs: ["docs/adr/**"],
    rule: "create-free",
    message: "an accepted ADR doesn't change: write a new ADR that supersedes it"
  },
  EVERYTHING_ELSE
]

/**
 * Node's glob leaves out any path segment that starts with a dot unless the glob spells the dot, so ** would skip
 * .claude/ or node_modules/.pnpm/. Both sides swap a leading dot for a character no path or glob uses, so dot
 * segments match like any other and a glob such as .claude/** still matches exactly what it names.
 */
const DOT = "․"
const undot = (text: string): string =>
  text.split("/").map((part) => (part.startsWith(".") ? `${DOT}${part.slice(1)}` : part)).join("/")

/** Whether the path (relative to the root) matches the glob: * stays inside one folder, ** crosses folders. */
export const matches = (rel: string, glob: string): boolean => matchesGlob(undot(rel), undot(glob))

/** The class of a path relative to the git root: the first in POLICY whose globs match it. */
export const classify = (rel: string): PolicyClass =>
  POLICY.find((entry) => entry.globs.some((glob) => matches(rel, glob))) ?? EVERYTHING_ELSE

/** Whether an Owns list grants the path. */
export const owned = (globs: ReadonlyArray<string>, rel: string): boolean => globs.some((glob) => matches(rel, glob))

/** Whether an edit to a path of this class is asked about when no Owns is set (or else is always allowed or never). */
export const asks = (entry: PolicyClass): boolean => entry.rule !== "never" && entry.rule !== "free"
