import { Effect, Schema } from "effect"
import type { Engine, EngineFailed, Finding } from "../../findings/index.ts"
import type { ProcessResult } from "../../platform/index.ts"
import { Process } from "../../platform/index.ts"
import { ignorePath, presetPath } from "../../../oxlint/index.js"
import { relativeTo } from "../engine/index.ts"
import {
  cyclomaticAndNpath,
  decodeDiagnostics,
  decodeNumbers,
  ENGINE,
  failed,
  isString,
  Output,
  projectArgs,
  resolveCommand,
  runOxlint
} from "./complexity.ts"
import type { Diagnostic } from "./complexity.ts"

export { cyclomaticAndNpath, decodeNumbers, ignorePath, Output, presetPath, resolveCommand }

/**
 * The arguments after the oxlint binary for a lint run; files left out lints the whole project. The file list comes
 * after `--`, so a committed file named like a flag (`--ignore-pattern=**.ts`) is linted as a path, not obeyed.
 */
export const lintArgs = (files?: ReadonlyArray<string>, worktrees: ReadonlyArray<string> = []): ReadonlyArray<string> => [
  ...projectArgs(presetPath, worktrees),
  ...(files === undefined ? [] : ["--", ...files])
]

/** The arguments that print the preset as oxlint resolves it, for the catalog's inherited entries. */
export const printConfigArgs: ReadonlyArray<string> = ["-c", presetPath, "--print-config"]

/** The extensions oxlint lints; other changed files (Markdown, JSON) are not passed to it. */
const LINTABLE = /\.(?:[cm]?[jt]sx?)$/u

const CODE = /^([^()\s]+)\(([^()\s]+)\)$/u

/** Plugins whose findings carry another name than print-config's: oxlint's react plugin reports its hooks rules as react-hooks. */
const PLUGIN_OF_CODE = new Map([["react-hooks", "react"]])

/**
 * A diagnostic's rule: `eslint(max-lines)` is `eslint/max-lines`; `react-hooks(rules-of-hooks)` is
 * `react/rules-of-hooks`, as print-config names it; a parse error, which has no code, is `parse-error`.
 */
export const ruleOfCode = (code: string | undefined): string | undefined => {
  if (code === undefined) {
    return "parse-error"
  }
  const match = CODE.exec(code)
  if (match === null) {
    return undefined
  }
  const [, plugin = "", rule = ""] = match
  return `${PLUGIN_OF_CODE.get(plugin) ?? plugin}/${rule}`
}

/**
 * oxlint's report of a disable comment that hid nothing (reportUnusedDisableDirectives, from the nkzw base). It has no
 * rule code, like a parse error, but it isn't one: standard:inline-suppression already reports every such comment,
 * used or not, so this report is dropped rather than shown as oxlint:parse-error.
 */
const UNUSED_DIRECTIVE = /^Unused \S+ directive \(no problems were reported(?: from .+)?\)\.?$/u

/** Whether a diagnostic is oxlint's unused-directive report, which check leaves to standard:inline-suppression. */
const isUnusedDirective = (diagnostic: Diagnostic): boolean =>
  diagnostic.code === undefined && UNUSED_DIRECTIVE.test(diagnostic.message)

const toFinding = (diagnostic: Diagnostic, root: string): Effect.Effect<Finding, EngineFailed> => {
  const rule = ruleOfCode(diagnostic.code)
  if (rule === undefined) {
    return Effect.fail(failed(`unreadable oxlint rule code ${diagnostic.code ?? ""}`))
  }
  const finding: Finding = {
    engine: ENGINE,
    rule,
    file: relativeTo(root, diagnostic.filename),
    severity: diagnostic.severity,
    message: diagnostic.message
  }
  const span = diagnostic.labels[0]?.span
  return Effect.succeed(span === undefined ? finding : { ...finding, line: span.line, col: span.column })
}

/** Turns oxlint's JSON into oxlint:<plugin>/<rule> findings; anything else it prints is EngineFailed. */
export const decode = (result: ProcessResult, root: string): Effect.Effect<ReadonlyArray<Finding>, EngineFailed> =>
  decodeDiagnostics(result).pipe(
    Effect.flatMap((diagnostics) =>
      Effect.forEach(diagnostics.filter((diagnostic) => !isUnusedDirective(diagnostic)), (diagnostic) =>
        toFinding(diagnostic, root))
    )
  )

/**
 * Runs the preset on the whole project, or on ctx.files when given; [] means nothing changed. Only JS and TS
 * files are passed on, so a change to Markdown alone runs nothing. ctx.worktrees' folders are left out.
 */
export const make: Effect.Effect<Engine, never, Process> = Effect.gen(function*() {
  const process = yield* Process
  return {
    name: ENGINE,
    run: (ctx) => {
      const files = ctx.files?.filter((file) => LINTABLE.test(file))
      if (files?.length === 0) {
        return Effect.succeed([])
      }
      return runOxlint(process, lintArgs(files, ctx.worktrees), ctx.root).pipe(
        Effect.flatMap((result) => decode(result, ctx.root))
      )
    }
  }
})

const RuleSetting = Schema.Union([Schema.String, Schema.Array(Schema.Unknown)])
const RuleMap = Schema.Record(Schema.String, RuleSetting)

/** The fields of `oxlint --print-config` the catalog reads. */
const PrintConfig = Schema.Struct({
  rules: RuleMap,
  overrides: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Struct({ rules: Schema.optionalKey(Schema.NullOr(RuleMap)) }))))
})
type PrintConfig = typeof PrintConfig.Type

export const decodePrintConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(PrintConfig))

const isOn = (setting: typeof RuleSetting.Type): boolean => {
  const level = isString(setting) ? setting : setting[0]
  return level === "deny" || level === "warn" || level === "error"
}

/**
 * A print-config rule name as a finding's rule: print-config leaves eslint rules bare and spells jsx-a11y
 * `jsx_a11y`, while findings say `eslint(...)` and `jsx-a11y(...)`.
 */
export const ruleOfConfigName = (name: string): string => {
  const slash = name.lastIndexOf("/")
  if (slash === -1) {
    return `eslint/${name}`
  }
  const plugin = name.slice(0, slash)
  return `${plugin === "jsx_a11y" ? "jsx-a11y" : plugin}/${name.slice(slash + 1)}`
}

/** Every rule the config turns on, at the top level or in any override, as finding rules, sorted. */
export const enabledRules = (config: PrintConfig): ReadonlyArray<string> => {
  const maps = [config.rules, ...(config.overrides ?? []).map((override) => override.rules ?? {})]
  const names = maps.flatMap((map) => Object.entries(map).filter(([, setting]) => isOn(setting)).map(([name]) => name))
  return [...new Set(names.map(ruleOfConfigName))].sort()
}

/** oxlint's built-in plugins, documented at oxc.rs under their print-config spelling. */
const BUILT_IN = new Set([
  "eslint",
  "typescript",
  "unicorn",
  "react",
  "react_perf",
  "jsx-a11y",
  "oxc",
  "import",
  "promise",
  "vitest",
  "jest",
  "jsdoc",
  "nextjs",
  "node",
  "vue"
])

/** The JS plugins Cloudflare's config brings, which have no oxc.rs pages: their docs are their repositories. */
const JS_PLUGIN_HOME = new Map([
  ["quality", "https://github.com/nkzw-tech/oxlint-config"],
  ["@nkzw", "https://github.com/nkzw-tech/eslint-plugin"],
  ["no-only-tests", "https://github.com/levibuzolic/eslint-plugin-no-only-tests"]
])

/** Where an inherited rule is documented; undefined for a JS plugin this package doesn't know. */
export const ruleUrl = (rule: string): string | undefined => {
  const slash = rule.lastIndexOf("/")
  const plugin = rule.slice(0, slash)
  if (BUILT_IN.has(plugin)) {
    const page = plugin === "jsx-a11y" ? "jsx_a11y" : plugin
    return `https://oxc.rs/docs/guide/usage/linter/rules/${page}/${rule.slice(slash + 1)}.html`
  }
  return JS_PLUGIN_HOME.get(plugin)
}

export const INHERITED_FIX = "Follow the rule's documentation"

/**
 * The since a generated doc carries, by rule id: the doc already on disk keeps its own, and a rule new to the catalog
 * gets the version being released, so the growth check and the release script see it as new in that version.
 */
type SinceOf = (id: string) => string

interface InheritedDoc {
  /** The doc's path under docs/rules/oxlint. */
  readonly path: string
  readonly content: string
}

class UnknownPlugin extends Schema.TaggedError<UnknownPlugin>()("UnknownPlugin", { rule: Schema.String }) {}

/**
 * The generated catalog entries for the rules the preset enables but doesn't add or configure (design P14):
 * one doc per rule, under inherited/<plugin>/<rule>.md, sorted by path.
 */
export const inheritedDocs = (
  enabled: ReadonlyArray<string>,
  handWritten: ReadonlySet<string>,
  since: SinceOf
): Effect.Effect<ReadonlyArray<InheritedDoc>, UnknownPlugin> =>
  Effect.forEach(enabled.filter((rule) => !handWritten.has(`${ENGINE}:${rule}`)), (rule) => {
    const url = ruleUrl(rule)
    if (url === undefined) {
      return Effect.fail(new UnknownPlugin({ rule }))
    }
    const id = `${ENGINE}:${rule}`
    const content = [
      "---",
      `id: ${id}`,
      `fix: ${INHERITED_FIX}`,
      "adr: cloudflare-config",
      `since: ${since(id)}`,
      `url: ${url}`,
      "---",
      "",
      `# ${id}`,
      "",
      "Generated by `src/acl/oxlint/gen-inherited.ts`; don't edit. This rule comes from `@cloudflare/oxlint-config` and the",
      "nkzw base it extends; the standard keeps it as they set it. The message is oxlint's own.",
      "",
      `**Fix:** follow the rule's documentation: ${url}`,
      "",
      "**Baselinable:** yes, like every oxlint rule, with an ADR saying why:",
      "`check --save-baseline --rule " + id + " --adr docs/adr/<name>.md`.",
      "",
      "**Why:** [cloudflare-config](../../../../adr/cloudflare-config.md).",
      ""
    ].join("\n")
    return Effect.succeed({ path: `inherited/${rule}.md`, content })
  }).pipe(Effect.map((docs) => [...docs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))))
