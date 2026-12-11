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
  | "Git"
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

/** Ends every Block message in a session with Owns, as medrengard's guard-owns did, naming the stuck file's path. */
export const stuckHint = (stuck: string): string => `If the slice really needs it, stop and write ${stuck}.`

export const OWNS_MESSAGE = "a slice's Owns is set by its design"

const GIT_MESSAGE = "it is git's own: change it only with git commands"

const CONFIG_MESSAGE = "config is part of the standard's gate"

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
  { name: "Git", globs: ["**/.git", "**/.git/**"], rule: "never", message: GIT_MESSAGE },
  // GitHub's config, all of the root's .github/: its workflows are the CI that judges every change, so a session can't
  // weaken the gate that checks its own work. Config, in an entry of its own before Generated: a committed action's
  // dist/ is code CI runs, and Stop lets Generated paths through. The rest of Config stays below, where
  // **/package.json can't catch Generated paths such as node_modules.
  { name: "Config", globs: [".github/**"], rule: "owned", message: CONFIG_MESSAGE },
  generated([".standard/fallow*.json"], "pnpm check"),
  generated(["pnpm-lock.yaml", "**/node_modules/**"], "pnpm install"),
  generated(["**/dist/**", "**/*.tsbuildinfo"], "pnpm build"),
  generated([".copier-answers.yml"], "copier update"),
  {
    name: "Baseline",
    globs: [".standard/baseline.json"],
    rule: "never",
    message: "a session can't add baseline entries (Stop fails any growth): if one is needed, tell the person, who adds " +
      "it with pnpm exec check --save-baseline --rule <id> --adr docs/adr/<name>.md"
  },
  { name: "Map", globs: ["standard.json"], rule: "map", message: "widening the map is a design change" },
  {
    name: "Config",
    // pnpm's own config (.npmrc can swap the shell scripts run in), and what hides files: git's ignore files, and
    // the .ignore files tools that walk the tree (fallow among them) obey. GitHub's .github/ is Config too, above.
    globs: [
      "**/package.json",
      "pnpm-workspace.yaml",
      "**/tsconfig*.json",
      "**/*.config.{ts,mts,cts,js,mjs,cjs}",
      "**/.npmrc",
      "**/.pnpmfile.cjs",
      "**/.gitignore",
      "**/.ignore"
    ],
    rule: "owned",
    message: CONFIG_MESSAGE
  },
  {
    name: "Guard wiring",
    globs: [".claude/**", ".codex/**", "AGENTS.md", "CLAUDE.md"],
    rule: "owned",
    message: "the guard's own wiring"
  },
  {
    name: "Tests",
    // The standard's own test names (map/fallow.ts), plus the tsx and jsx ones Vitest also runs; the snapshots a test
    // compares with; and test folders at any depth, for their helpers.
    globs: [
      "**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "**/__snapshots__/**",
      "**/testing/**",
      "**/fixtures/**",
      "**/test/**"
    ],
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

/** What PreEdit blocks outside the root, Owns or not: the guard's own record, and git's folders for the root. */
export const GUARD_STATE = { name: "Guard state", message: "it is the guard's own record of the session" } as const
export const GIT_FOLDER = { name: "Git", message: GIT_MESSAGE } as const

/**
 * The harnesses' own settings, which can turn hooks off: under a Claude Code settings folder and a Codex home
 * (settings.ts). With Owns, PreEdit blocks them; with none, the harness asks the person itself.
 */
export const HARNESS_SETTINGS = {
  claude: ["settings*.json"],
  codex: ["config.toml", "hooks.json", "hooks/**"],
  name: "Harness settings",
  message: "it is the harness's own settings, where hooks are turned on and off"
} as const
