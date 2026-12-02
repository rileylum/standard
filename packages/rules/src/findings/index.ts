import { Schema } from "effect"
import type { Effect } from "effect"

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
}

export class EngineFailed extends Schema.TaggedError<EngineFailed>()("EngineFailed", {
  engine: Schema.String,
  message: Schema.String
}) {}

/** The project uses something this version of check doesn't support; check stops (exit 2) with this message. */
export class Unsupported extends Schema.TaggedError<Unsupported>()("Unsupported", {
  message: Schema.String
}) {}

/** A tool check runs. An engine that can narrow must honour files and baseRef. */
export interface Engine {
  readonly name: string
  readonly run: (ctx: EngineContext) => Effect.Effect<ReadonlyArray<Finding>, EngineFailed>
}

/** 1 when at least one error is left; warnings alone exit 0. */
export const exitCode = (findings: ReadonlyArray<Finding>): 0 | 1 =>
  findings.some((finding) => finding.severity === "error") ? 1 : 0

const location = (finding: Finding): string =>
  finding.line === undefined
    ? finding.file
    : finding.col === undefined
    ? `${finding.file}:${finding.line}`
    : `${finding.file}:${finding.line}:${finding.col}`

const indent = (text: string): string =>
  text.split("\n").map((line) => `  ${line}`).join("\n")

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
    `${location(finding)}  ${finding.severity}  ${ruleId(finding)}`,
    indent(finding.message),
    finding.fix === undefined ? undefined : indent(`Fix: ${finding.fix}`),
    see(finding) === undefined ? undefined : indent(see(finding) ?? "")
  ].filter((line) => line !== undefined).join("\n")

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

const encodeFindings = Schema.encodeSync(Schema.Struct({ findings: Schema.Array(Finding) }))

/** Human output is one block per finding plus a count; json is `{ "findings": [...] }`. */
export const render = (findings: ReadonlyArray<Finding>, format: "human" | "json"): string => {
  if (format === "json") {
    return `${JSON.stringify(encodeFindings({ findings }), null, 2)}\n`
  }
  const errors = findings.filter((finding) => finding.severity === "error").length
  const summary = `${plural(errors, "error")}, ${plural(findings.length - errors, "warning")}`
  return [...findings.map(renderOne), summary].join("\n\n") + "\n"
}
