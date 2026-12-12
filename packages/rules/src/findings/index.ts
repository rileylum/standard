import { Schema } from "effect"
import type { Effect, Option } from "effect"

const Severity = Schema.Literals(["error", "warning"])
export type Severity = typeof Severity.Type

/**
 * One problem, from any engine, in the shape check prints, baselines and documents.
 * file is relative to the consumer root. A finding with no source location names the file it is about
 * (standard.json, package.json, tsconfig.json) and leaves out line and col.
 */
const Finding = Schema.Struct({
  engine: Schema.NonEmptyString,
  rule: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
  line: Schema.optionalKey(Schema.Int),
  col: Schema.optionalKey(Schema.Int),
  severity: Severity,
  message: Schema.String,
  fix: Schema.optionalKey(Schema.String),
  doc: Schema.optionalKey(Schema.String),
  adr: Schema.optionalKey(Schema.String)
})
export type Finding = typeof Finding.Type

/** The catalog and baseline key of a finding: `<engine>:<rule>`. */
export const ruleId = (finding: Pick<Finding, "engine" | "rule">): string => `${finding.engine}:${finding.rule}`

export interface EngineContext {
  readonly root: string
  /** Files to narrow to; left out means the whole project, [] means no file changed. */
  readonly files?: ReadonlyArray<string>
  /** With files: the paths deleted since baseRef, which files leaves out. */
  readonly deleted?: ReadonlyArray<string>
  /** The ref changes are counted from, for engines that narrow by ref. */
  readonly baseRef?: string
  /**
   * With files: the project's tsconfig.json and the configs it extends, relative to the root. A change to one (a paths
   * alias, say) can change the verdict on files nobody edited, so an engine that resolves imports runs on the whole
   * project when one is among files.
   */
  readonly configs?: ReadonlyArray<string>
  /**
   * The folders of the workspace packages pnpm-workspace.yaml's packages: globs match, relative to the root (the root
   * itself left out). Tool configs at their roots are exempt from standard:unmapped-file, as at the project root.
   */
  readonly packageRoots?: ReadonlyArray<string>
  /**
   * The folders of the linked git worktrees under the root, relative to it: other checkouts of the project, not part
   * of it, so an engine that walks the tree leaves them out (worktreeGlob). Left out when there are none.
   */
  readonly worktrees?: ReadonlyArray<string>
}

/**
 * Characters a glob reads as syntax, each matched literally inside a one-character class: `*` → `[*]`. A backslash is
 * an escape to both tools (oxlint reads `s\r\c/**` as `src/**`), so it becomes `[\\]`, a class holding an escaped
 * backslash, which matches one `\` whether a class takes `\` as an escape or not.
 */
const GLOB_SYNTAX = /[*?[{}\\]/gu

/** One glob character as a one-character class that matches only it. */
const literal = (char: string): string => (char === "\\" ? String.raw`[\\]` : `[${char}]`)

/**
 * The glob for everything in a worktree's folder (relative to the root): `<folder>/**`, with glob syntax in the
 * folder's name escaped as a one-character class, which oxlint's and fallow's globs both read. A leading `!` becomes
 * `[\!]`, so an ignore list doesn't take it as an exception: fallow 3.52 rejects `\!wt/**` as an absolute path and
 * reads `[!]` as an unclosed negated class, and both tools match `[\!]wt/**` to `!wt/` only, and `s[\\]r[\\]c/**` and
 * `[\\]wt/**` to `s\r\c/` and `\wt/` only (run-checked with oxlint 1.95.0 and fallow 3.52.0).
 */
export const worktreeGlob = (folder: string): string =>
  `${folder.replaceAll(GLOB_SYNTAX, literal).replace(/^!/u, String.raw`[\!]`)}/**`

/** What the check of the project's tsconfig.json gives, before the engines run. */
export interface TsconfigReport {
  /** standard:tsconfig-drift findings. */
  readonly findings: ReadonlyArray<Finding>
  /**
   * The files tsc takes as the project's own (--showConfig's files), relative to the root; none when tsc can't show
   * the config.
   */
  readonly files: Option.Option<ReadonlyArray<string>>
  /**
   * The JavaScript files among files that tsc takes but doesn't type-check (R20): checkJs is off and the file's leading
   * comments don't hold // @ts-check. allowJs alone takes a file without checking it.
   */
  readonly unchecked: ReadonlyArray<string>
  /** tsconfig.json and every config it extends that lies under the root outside node_modules, relative to the root. */
  readonly configs: ReadonlyArray<string>
}

export class EngineFailed extends Schema.TaggedError<EngineFailed>()("EngineFailed", {
  engine: Schema.String,
  message: Schema.String
}) {}

/** The project uses something this version of check doesn't support; check stops (exit 2) with this message. */
export class Unsupported extends Schema.TaggedError<Unsupported>()("Unsupported", {
  message: Schema.String
}) {}

/** The project has no tsconfig.json, which check type-checks it through; check stops (exit 2). */
export class TsconfigMissing extends Schema.TaggedError<TsconfigMissing>()("TsconfigMissing", {
  root: Schema.String
}) {}

/**
 * TypeScript reports errors in the project's config (an unknown option, a syntax error, an include that matches
 * nothing, a types entry it can't find), so check can't type-check the project as configured; it stops (exit 2) with
 * tsc's own lines.
 */
export class TsconfigInvalid extends Schema.TaggedError<TsconfigInvalid>()("TsconfigInvalid", {
  errors: Schema.Array(Schema.String)
}) {}

/** A tool check runs. An engine that can narrow must honour files and baseRef. */
export interface Engine {
  readonly name: string
  readonly run: (ctx: EngineContext) => Effect.Effect<ReadonlyArray<Finding>, EngineFailed>
}

/** 1 when at least one error is left; warnings alone exit 0. */
export const exitCode = (findings: ReadonlyArray<Finding>): 0 | 1 =>
  findings.some((finding) => finding.severity === "error") ? 1 : 0

/** C0 controls but tab and newline, DEL, and C1 controls: what a terminal could act on rather than print. */
const isControl = (code: number): boolean => (code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f)

const escaped = (char: string): string => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`

/**
 * Text from the project (a file name, a message quoting code) as human output prints it: control characters are
 * written as \xNN, so a committed file name holding an escape sequence can't drive the reader's terminal. multiline
 * keeps newlines (messages span lines); a file name escapes them too.
 */
const printable = (text: string, multiline: boolean): string =>
  Array.from(text, (char) =>
    isControl(char.codePointAt(0) ?? 0) || (!multiline && (char === "\n" || char === "\t")) ? escaped(char) : char).join(
      ""
    )

const location = (finding: Finding): string => {
  const file = printable(finding.file, false)
  return finding.line === undefined
    ? file
    : finding.col === undefined
    ? `${file}:${finding.line}`
    : `${file}:${finding.line}:${finding.col}`
}

const indent = (text: string): string =>
  printable(text, true).split("\n").map((line) => `  ${line}`).join("\n")

const see = (finding: Finding): string | undefined => {
  if (finding.doc !== undefined && finding.adr !== undefined) {
    return `See: ${finding.doc} (ADR: ${finding.adr})`
  }
  if (finding.doc !== undefined) {
    return `See: ${finding.doc}`
  }
  if (finding.adr !== undefined) {
    return `See: ADR: ${finding.adr}`
  }
  return undefined
}

const renderOne = (finding: Finding): string =>
  [
    `${location(finding)}  ${finding.severity}  ${printable(ruleId(finding), false)}`,
    indent(finding.message),
    finding.fix === undefined ? undefined : indent(`Fix: ${finding.fix}`),
    see(finding) === undefined ? undefined : indent(see(finding) ?? "")
  ].filter((line) => line !== undefined).join("\n")

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

/** One rule's warnings: how many, and the fix of the first. */
interface RuleWarnings {
  readonly count: number
  readonly fix: string | undefined
}

/** The warnings as one line per rule, sorted by rule id: count, id and fix. */
const warningLines = (warnings: ReadonlyArray<Finding>): ReadonlyArray<string> => {
  const byRule = new Map<string, RuleWarnings>()
  for (const finding of warnings) {
    const seen = byRule.get(ruleId(finding))
    byRule.set(ruleId(finding), { count: (seen?.count ?? 0) + 1, fix: seen === undefined ? finding.fix : seen.fix })
  }
  return [...byRule.keys()].sort().map((rule) => {
    const { count, fix } = byRule.get(rule) ?? { count: 0, fix: undefined }
    return `  ${plural(count, "warning")}  ${printable(rule, false)}${fix === undefined ? "" : `  Fix: ${printable(fix, false)}`}`
  })
}

/**
 * A (rule, file) pair the baseline allows more of than check found (R21): a count that could be tightened. It isn't
 * a finding and doesn't change the exit code, but left alone it lets that many new findings in unseen.
 */
const Slack = Schema.Struct({
  rule: Schema.String,
  file: Schema.String,
  allowed: Schema.Int,
  found: Schema.Int
})
export type Slack = typeof Slack.Type

/**
 * One function's complexity, as `--complexity` lists it: advice, never a finding. file is relative to the consumer
 * root, and line and col (both 1-based) are where the function starts. nesting is its deepest decision point's depth.
 */
const FunctionComplexity = Schema.Struct({
  file: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  line: Schema.Int,
  col: Schema.Int,
  cognitive: Schema.Int,
  cyclomatic: Schema.Int,
  nesting: Schema.Int,
  lines: Schema.Int,
  params: Schema.Int
})
export type FunctionComplexity = typeof FunctionComplexity.Type

const byWorst = (a: FunctionComplexity, b: FunctionComplexity): number =>
  b.cognitive - a.cognitive || b.cyclomatic - a.cyclomatic || b.lines - a.lines ||
  a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col

/**
 * The functions by cognitive complexity, then cyclomatic, then lines, all descending; ties by position, so two runs
 * give the same order. With files, only the functions in them.
 */
export const worstFirst = (
  functions: ReadonlyArray<FunctionComplexity>,
  files?: ReadonlyArray<string>
): ReadonlyArray<FunctionComplexity> => {
  const wanted = files === undefined ? undefined : new Set(files)
  return functions.filter((row) => wanted === undefined || wanted.has(row.file)).sort(byWorst)
}

const encodeOutput = Schema.encodeSync(Schema.Struct({
  findings: Schema.Array(Finding),
  slack: Schema.Array(Slack),
  complexity: Schema.optionalKey(Schema.Array(FunctionComplexity)),
  complexityUnavailable: Schema.optionalKey(Schema.String)
}))

interface RenderOptions {
  /** Human output: list each warning in full, as errors are. Without it, warnings are one line per rule (R14). */
  readonly warnings?: boolean
  /** The baseline's slack, printed after the summary as one note per pair. */
  readonly slack?: ReadonlyArray<Slack>
  /** The functions --complexity lists, worst first; left out when it wasn't asked for, which prints nothing. */
  readonly complexity?: ReadonlyArray<FunctionComplexity>
  /** Why --complexity has no list to give: json says it in the list's place; human output leaves it to stderr. */
  readonly complexityUnavailable?: string
  /** The run covers only the changed files (--affected), so an empty complexity list says that of them alone. */
  readonly affected?: boolean
}

const slackLine = ({ allowed, file, found, rule }: Slack): string =>
  `baseline allows ${allowed} ${printable(rule, false)} in ${printable(file, false)}, found ${found} — run check ` +
  "--save-baseline to tighten it"

/** How many functions human output lists; json has them all. */
const MOST_COMPLEX = 10

/** The doc that explains the list's numbers, as a consumer's install has it. */
const COMPLEXITY_DOC = "node_modules/@standard/rules/docs/complexity.md"

const complexityLine = ({ cognitive, cyclomatic, file, line, lines, name, nesting }: FunctionComplexity): string =>
  `  ${printable(file, false)}:${line} ${printable(name, false)} — cognitive ${cognitive}, cyclomatic ${cyclomatic}, ` +
  `nesting ${nesting}, ${lines} lines`

const complexityBlock = (functions: ReadonlyArray<FunctionComplexity>, affected: boolean): string =>
  functions.length === 0
    ? affected ? "No functions in the changed files." : "No functions to measure."
    : [
      `Most complex functions (advice, not a gate; --format json lists all ${functions.length}; see ${COMPLEXITY_DOC}):`,
      ...functions.slice(0, MOST_COMPLEX).map(complexityLine)
    ].join("\n")

const humanBlocks = (findings: ReadonlyArray<Finding>, options: RenderOptions): ReadonlyArray<string> => {
  const errors = findings.filter((finding) => finding.severity === "error")
  const warnings = findings.filter((finding) => finding.severity === "warning")
  const summary = `${plural(errors.length, "error")}, ${plural(warnings.length, "warning")}`
  if (options.warnings === true || warnings.length === 0) {
    return [...findings.map(renderOne), summary]
  }
  const grouped = ["Warnings, by rule (--warnings lists each one):", ...warningLines(warnings)].join("\n")
  return [...errors.map(renderOne), grouped, summary]
}

/**
 * Human output is one block per error, then the warnings as one line per rule (or one block each, with warnings),
 * then a count, then a note per pair of baseline slack, then the most complex functions when complexity is given; json
 * is `{ "findings": [...], "slack": [...] }`, every finding in full, with every function under "complexity" when given,
 * or the reason there is no list under "complexityUnavailable".
 */
export const render = (findings: ReadonlyArray<Finding>, format: "human" | "json", options: RenderOptions = {}): string => {
  const slack = options.slack ?? []
  const { complexity, complexityUnavailable } = options
  if (format === "json") {
    const list = complexity === undefined ? {} : { complexity }
    const unavailable = complexityUnavailable === undefined ? {} : { complexityUnavailable }
    return `${JSON.stringify(encodeOutput({ findings, slack, ...list, ...unavailable }), null, 2)}\n`
  }
  const notes = slack.length === 0 ? [] : [slack.map(slackLine).join("\n")]
  const advice = complexity === undefined ? [] : [complexityBlock(complexity, options.affected === true)]
  return [...humanBlocks(findings, options), ...notes, ...advice].join("\n\n") + "\n"
}
