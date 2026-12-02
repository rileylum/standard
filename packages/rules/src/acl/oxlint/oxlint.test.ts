import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option, Ref, Schema } from "effect"
import { load } from "../../catalog/index.ts"
import { Files, layer as platformLayer } from "../../platform/index.ts"
import { ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import {
  decode,
  decodePrintConfig,
  enabledRules,
  INHERITED_FIX,
  inheritedDocs,
  make,
  Output,
  presetPath,
  ruleOfCode,
  ruleOfConfigName,
  ruleUrl
} from "./index.ts"
import type { RecordedFixture } from "./testing/index.ts"
import { printConfigRecording, recordings } from "./testing/index.ts"

const ROOT = "/fixture"
const packageDir = fileURLToPath(new URL("../../../", import.meta.url))
const oxlintDocs = `${packageDir}docs/rules/oxlint`

/** Design P6/P8: one violation fixture per rule the preset adds or configures, each yielding exactly that rule. */
const violations: ReadonlyArray<readonly [RecordedFixture, string]> = [
  ["violations/oxlint-eslint-complexity", "eslint/complexity"],
  ["violations/oxlint-eslint-max-depth", "eslint/max-depth"],
  ["violations/oxlint-eslint-max-params", "eslint/max-params"],
  ["violations/oxlint-eslint-max-lines-per-function", "eslint/max-lines-per-function"],
  ["violations/oxlint-eslint-max-lines", "eslint/max-lines"],
  ["violations/oxlint-eslint-no-console", "eslint/no-console"],
  ["violations/oxlint-eslint-no-restricted-properties", "eslint/no-restricted-properties"],
  ["violations/oxlint-eslint-no-restricted-globals", "eslint/no-restricted-globals"],
  ["violations/oxlint-eslint-no-restricted-imports", "eslint/no-restricted-imports"],
  ["violations/oxlint-standard-no-export-all", "standard/no-export-all"],
  ["violations/oxlint-standard-no-root-reexport", "standard/no-root-reexport"],
  ["violations/oxlint-anti-slop-no-module-mocking", "anti-slop/no-module-mocking"],
  ["violations/oxlint-anti-slop-no-runtime-typeof", "anti-slop/no-runtime-typeof"],
  ["violations/oxlint-anti-slop-no-shape-in-symbol-names", "anti-slop/no-shape-in-symbol-names"],
  ["violations/oxlint-anti-slop-no-unknown-parameters", "anti-slop/no-unknown-parameters"],
  [
    "violations/oxlint-anti-slop-require-safety-comment-for-type-assertion",
    "anti-slop/require-safety-comment-for-type-assertion"
  ],
  ["violations/oxlint-anti-slop-effect-no-manual-effect-error-tag", "anti-slop-effect/no-manual-effect-error-tag"],
  ["violations/oxlint-anti-slop-effect-no-manual-tag-comparison", "anti-slop-effect/no-manual-tag-comparison"],
  [
    "violations/oxlint-anti-slop-effect-no-manual-tagged-construction",
    "anti-slop-effect/no-manual-tagged-construction"
  ],
  [
    "violations/oxlint-anti-slop-effect-no-service-constructor-imports",
    "anti-slop-effect/no-service-constructor-imports"
  ],
  ["violations/oxlint-anti-slop-effect-prefer-effect-match", "anti-slop-effect/prefer-effect-match"]
]

describe("acl/oxlint decode", () => {
  for (const [fixture, rule] of violations) {
    it.effect(`${fixture} gives exactly one oxlint:${rule}`, () =>
      Effect.gen(function*() {
        const findings = yield* decode(recordings[fixture], ROOT)
        expect(findings.map((finding) => `${finding.engine}:${finding.rule}`)).toEqual([`oxlint:${rule}`])
      }))
  }

  it.effect("the recorded oxlint fixtures are exactly those in the table above", () =>
    Effect.sync(() => {
      const recorded = Object.keys(recordings).filter((fixture) => fixture.startsWith("violations/oxlint-")).sort()
      expect(recorded).toEqual(violations.map(([fixture]) => fixture).sort())
    }))

  it.effect("clean, ts-type-error and effect-floatingEffect give none", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings.clean, ROOT)).toEqual([])
      expect(yield* decode(recordings["violations/ts-type-error"], ROOT)).toEqual([])
      expect(yield* decode(recordings["violations/effect-floatingEffect"], ROOT)).toEqual([])
    }))

  it.effect("eslint(no-console) becomes oxlint:eslint/no-console at its line and column", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings["violations/oxlint-eslint-no-console"], ROOT)).toEqual([{
        engine: "oxlint",
        rule: "eslint/no-console",
        file: "src/billing/index.ts",
        line: 12,
        col: 3,
        severity: "error",
        message: "Unexpected console statement."
      }])
    }))

  it.effect("a parse error, which has no code, is oxlint:parse-error", () =>
    Effect.gen(function*() {
      const stdout = JSON.stringify({
        diagnostics: [{
          message: "Unexpected token",
          severity: "error",
          filename: "src/a.ts",
          labels: [{ span: { offset: 19, length: 0, line: 2, column: 1 } }]
        }]
      })
      const findings = yield* decode({ stdout, stderr: "", code: 1 }, ROOT)
      expect(findings.map((finding) => [finding.rule, finding.line, finding.col])).toEqual([["parse-error", 2, 1]])
    }))

  it.effect("'No files found to lint' is no findings; other text, or an exit above 1, is EngineFailed", () =>
    Effect.gen(function*() {
      const none = "No files found to lint. Please check your paths and ignore patterns.\n{ \"diagnostics\": [] }"
      expect(yield* decode({ stdout: none, stderr: "", code: 1 }, ROOT)).toEqual([])
      const missing = "Failed to find type-aware linter executable."
      const unreadable = yield* Effect.flip(decode({ stdout: missing, stderr: "", code: 1 }, ROOT))
      expect(unreadable._tag).toBe("EngineFailed")
      expect(unreadable.message).toContain("type-aware")
      const crashed = yield* Effect.flip(decode({ stdout: "", stderr: "panic", code: 101 }, ROOT))
      expect(crashed.message).toContain("exited 101")
    }))

  it.effect("rule codes and print-config names map to the same rule", () =>
    Effect.sync(() => {
      expect(ruleOfCode("eslint(max-lines)")).toBe("eslint/max-lines")
      expect(ruleOfCode("@nkzw(no-instanceof)")).toBe("@nkzw/no-instanceof")
      expect(ruleOfCode("jsx-a11y(alt-text)")).toBe("jsx-a11y/alt-text")
      expect(ruleOfConfigName("max-lines")).toBe("eslint/max-lines")
      expect(ruleOfConfigName("jsx_a11y/alt-text")).toBe("jsx-a11y/alt-text")
      expect(ruleOfConfigName("@nkzw/no-instanceof")).toBe("@nkzw/no-instanceof")
    }))
})

const OutputJson = Schema.fromJsonString(Output)

const onlyEngineFailed = (exit: Exit.Exit<unknown, { readonly _tag: string }>) => {
  if (Exit.isFailure(exit)) {
    const failures = exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error._tag)
    expect(failures).toEqual(["EngineFailed"])
  }
}

describe("acl/oxlint properties", () => {
  it.prop("the output Schema round-trips through JSON", { output: Output }, ({ output }) => {
    // Compared as JSON: the arbitrary can generate -0, which JSON writes as 0.
    const json = Schema.encodeSync(OutputJson)(output)
    expect(Schema.encodeSync(OutputJson)(Schema.decodeUnknownSync(OutputJson)(json))).toBe(json)
  })

  it.prop(
    "any output decodes or fails with EngineFailed, never throws or dies",
    { stdout: Schema.String, code: Schema.Int },
    ({ code, stdout }) => onlyEngineFailed(Effect.runSyncExit(decode({ stdout, stderr: "", code }, ROOT)))
  )

  it.prop(
    "any well-formed output gives findings or EngineFailed (an unreadable rule code)",
    { output: Output },
    ({ output }) =>
      onlyEngineFailed(Effect.runSyncExit(decode({ stdout: Schema.encodeSync(OutputJson)(output), stderr: "", code: 1 }, ROOT)))
  )
})

const argsOf = (calls: ReadonlyArray<{ readonly args: ReadonlyArray<string> }>) =>
  calls.map((call) => call.args.slice(call.args.indexOf("-c")))

describe("acl/oxlint engine", () => {
  it.effect("ctx.files with one file passes only that path to oxlint, with the preset and JSON output", () =>
    Effect.gen(function*() {
      const engine = yield* make
      expect(yield* engine.run({ root: ROOT, files: ["src/billing/index.ts"] })).toHaveLength(1)
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls.map((call) => [call.cmd, call.cwd])).toEqual([["env", ROOT]])
      expect(calls[0]?.args[0]).toMatch(/^OXLINT_TSGOLINT_PATH=.*tsgolint/)
      expect(argsOf(calls)).toEqual([["-c", presetPath, "-f", "json", "src/billing/index.ts"]])
    }).pipe(Effect.provide(processLayer(() => recordings["violations/oxlint-eslint-no-console"]))))

  it.effect("without ctx.files lints the whole project: no paths", () =>
    Effect.gen(function*() {
      const engine = yield* make
      yield* engine.run({ root: ROOT })
      expect(argsOf(yield* Ref.get(yield* ProcessCalls))).toEqual([["-c", presetPath, "-f", "json"]])
    }).pipe(Effect.provide(processLayer(() => recordings.clean))))

  it.effect("files: [] or only non-JS files runs nothing and returns []", () =>
    Effect.gen(function*() {
      const engine = yield* make
      expect(yield* engine.run({ root: ROOT, files: [] })).toEqual([])
      expect(yield* engine.run({ root: ROOT, files: ["README.md", "standard.json"] })).toEqual([])
      expect(yield* Ref.get(yield* ProcessCalls)).toEqual([])
    }).pipe(Effect.provide(processLayer(() => recordings.clean))))

  it.effect("JS and TS files of every extension are passed on, others dropped", () =>
    Effect.gen(function*() {
      const engine = yield* make
      const files = ["a.ts", "b.tsx", "c.mts", "d.cts", "e.js", "f.jsx", "g.mjs", "h.cjs", "i.json", "j.md"]
      yield* engine.run({ root: ROOT, files })
      const [args] = argsOf(yield* Ref.get(yield* ProcessCalls))
      expect(args?.slice(4)).toEqual(files.slice(0, 8))
    }).pipe(Effect.provide(processLayer(() => recordings.clean))))
})

const idOf = (text: string): string | undefined => /^id:\s*(\S+)\s*$/mu.exec(text)?.[1]

/** The ids of the hand-written oxlint docs: every doc under docs/rules/oxlint except inherited/. */
const handWrittenIds = Effect.gen(function*() {
  const files = yield* Files
  const paths = (yield* files.list(oxlintDocs)).filter((path) => path.endsWith(".md") && !path.startsWith("inherited/"))
  const ids = yield* Effect.forEach(paths, (path) => files.read(`${oxlintDocs}/${path}`).pipe(Effect.map(idOf)))
  return ids.filter((id) => id !== undefined)
})

describe("the shipped oxlint catalog", () => {
  it.effect("every rule the preset enables has an entry, and every hand-written entry is an enabled rule", () =>
    Effect.gen(function*() {
      const config = yield* decodePrintConfig(printConfigRecording.stdout)
      const enabled = enabledRules(config).map((rule) => `oxlint:${rule}`)
      const catalog = yield* load(`${packageDir}docs`)
      expect(enabled.filter((id) => !catalog.entries.has(id))).toEqual([])
      expect((yield* handWrittenIds).filter((id) => id !== "oxlint:parse-error" && !enabled.includes(id))).toEqual([])
      expect(enabled).toContain("oxlint:eslint/max-lines")
      expect(enabled).toContain("oxlint:standard/no-root-reexport")
      expect(enabled).not.toContain("oxlint:quality/no-object-parameters")
    }).pipe(Effect.provide(platformLayer)))

  it.effect("every finding in the recordings is catalogued", () =>
    Effect.gen(function*() {
      const catalog = yield* load(`${packageDir}docs`)
      for (const recording of Object.values(recordings)) {
        yield* catalog.enrich(yield* decode(recording, ROOT))
      }
    }).pipe(Effect.provide(platformLayer)))

  it.effect("re-running the generator on the recorded print-config changes no file", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const config = yield* decodePrintConfig(printConfigRecording.stdout)
      const generated = yield* inheritedDocs(enabledRules(config), new Set(yield* handWrittenIds))
      const onDisk = (yield* files.list(`${oxlintDocs}/inherited`)).filter((path) => path.endsWith(".md"))
      expect(onDisk.map((path) => `inherited/${path}`).sort()).toEqual(generated.map((doc) => doc.path))
      for (const doc of generated) {
        expect(yield* files.read(`${oxlintDocs}/${doc.path}`)).toBe(doc.content)
      }
      expect(generated[0]?.content).toContain(`fix: ${INHERITED_FIX}`)
    }).pipe(Effect.provide(platformLayer)))

  it.effect("the generator's oxc.rs url pattern matches the url oxlint itself reports", () =>
    Effect.sync(() => {
      const diagnostics = Object.values(recordings).flatMap((recording) => {
        const output = Schema.decodeUnknownOption(OutputJson)(recording.stdout)
        return Option.match(output, { onNone: () => [], onSome: (value) => value.diagnostics })
      }).filter((diagnostic) => diagnostic.url !== undefined)
      expect(diagnostics.length).toBeGreaterThan(0)
      for (const diagnostic of diagnostics) {
        expect(ruleUrl(ruleOfCode(diagnostic.code) ?? "")).toBe(diagnostic.url)
      }
      expect(ruleUrl("jsx-a11y/alt-text")).toBe("https://oxc.rs/docs/guide/usage/linter/rules/jsx_a11y/alt-text.html")
    }))

  it.effect("an enabled rule from a JS plugin the generator doesn't know is UnknownPlugin", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(inheritedDocs(["mystery/rule"], new Set()))
      expect(error._tag).toBe("UnknownPlugin")
    }))
})
