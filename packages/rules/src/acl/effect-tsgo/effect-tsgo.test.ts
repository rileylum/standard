import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Ref, Schema } from "effect"
import { load } from "../../catalog/index.ts"
import { Files, layer as platformLayer } from "../../platform/index.ts"
import { ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { decode, make, Output } from "./index.ts"
import { recordings } from "./testing/index.ts"

const ROOT = "/fixture"
const packageDir = fileURLToPath(new URL("../../../", import.meta.url))

describe("acl/effect-tsgo decode", () => {
  it.effect("the floatingEffect recording gives exactly one effect:floatingEffect at a.ts:2:1", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings["violations/effect-floatingEffect"], ROOT)).toEqual([{
        engine: "effect",
        rule: "floatingEffect",
        file: "src/billing/a.ts",
        line: 2,
        col: 1,
        severity: "error",
        message: "This Effect value is neither yielded nor used in an assignment."
      }])
    }))

  it.effect("the clean and ts-type-error recordings give none", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings.clean, ROOT)).toEqual([])
      expect(yield* decode(recordings["violations/ts-type-error"], ROOT)).toEqual([])
    }))

  it.effect("drops message-severity diagnostics and keeps warnings", () =>
    Effect.gen(function*() {
      const diagnostic = { file: "/fixture/src/a.ts", line: 1, column: 1, code: 1, message: "m" }
      const stdout = JSON.stringify({
        diagnostics: [
          { ...diagnostic, severity: "message", name: "effectFnOpportunity" },
          { ...diagnostic, severity: "warning", name: "unstableApiUsage" }
        ],
        summary: { errors: 0, warnings: 1 }
      })
      const findings = yield* decode({ stdout, stderr: "", code: 0 }, ROOT)
      expect(findings.map((finding) => [finding.rule, finding.severity])).toEqual([["unstableApiUsage", "warning"]])
    }))

  it.effect("a tool failure without JSON, such as DiscoveryError, is EngineFailed", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(decode({ stdout: "", stderr: "DiscoveryError: typescript not found", code: 1 }, ROOT))
      expect(error._tag).toBe("EngineFailed")
      expect(error.message).toContain("DiscoveryError")
    }))
})

const OutputJson = Schema.fromJsonString(Output)

describe("acl/effect-tsgo properties", () => {
  it.prop("the output Schema round-trips through JSON", { output: Output }, ({ output }) => {
    // Compared as JSON: the arbitrary can generate -0, which JSON writes as 0.
    const json = Schema.encodeSync(OutputJson)(output)
    expect(Schema.encodeSync(OutputJson)(Schema.decodeUnknownSync(OutputJson)(json))).toBe(json)
  })

  it.prop(
    "any output decodes or fails with EngineFailed, never throws or dies",
    { stdout: Schema.String, code: Schema.Int },
    ({ code, stdout }) => {
      const exit = Effect.runSyncExit(decode({ stdout, stderr: "", code }, ROOT))
      if (Exit.isFailure(exit)) {
        const failures = exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error._tag)
        expect(failures).toEqual(["EngineFailed"])
      }
    }
  )
})

describe("acl/effect-tsgo engine", () => {
  it.effect("runs this package's effect-tsgo on the whole project, errors and warnings only", () =>
    Effect.gen(function*() {
      const engine = yield* make
      expect(yield* engine.run({ root: ROOT, files: [] })).toHaveLength(1)
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls).toEqual([{
        cmd: "effect-tsgo",
        args: ["diagnostics", "--project", "tsconfig.json", "--format", "json", "--severity", "error,warning"],
        cwd: ROOT,
        bin: { pkg: "@effect/tsgo", bin: "effect-tsgo" }
      }])
    }).pipe(Effect.provide(processLayer(() => recordings["violations/effect-floatingEffect"]))))
})

const SeverityMap = Schema.Record(Schema.String, Schema.String)
const RuleDefaults = Schema.Struct({
  definitions: Schema.Struct({
    effectLanguageServicePluginDiagnosticSeverityDefinition: Schema.Struct({
      properties: Schema.Record(Schema.String, Schema.Struct({ default: Schema.String }))
    })
  })
})
const BaseTsconfig = Schema.Struct({
  compilerOptions: Schema.Struct({
    plugins: Schema.Array(Schema.Struct({ name: Schema.String, diagnosticSeverity: SeverityMap }))
  })
})

describe("the shipped catalog", () => {
  it.effect("has an entry for ts:type-error and every Effect rule tsconfig/base.json reports", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const require = createRequire(import.meta.url)
      const schemaFile = `${require.resolve("@effect/tsgo/package.json").replace(/package\.json$/, "")}schema.json`
      const defaults = Schema.decodeUnknownSync(Schema.fromJsonString(RuleDefaults))(yield* files.read(schemaFile))
      const base = Schema.decodeUnknownSync(Schema.fromJsonString(BaseTsconfig))(
        yield* files.read(`${packageDir}tsconfig/base.json`)
      )
      const plugin = base.compilerOptions.plugins.find((entry) => entry.name === "@effect/language-service")
      const severities = {
        ...Object.fromEntries(
          Object.entries(defaults.definitions.effectLanguageServicePluginDiagnosticSeverityDefinition.properties)
            .map(([rule, { default: severity }]) => [rule, severity])
        ),
        ...plugin?.diagnosticSeverity
      }
      const reported = Object.entries(severities)
        .filter(([, severity]) => severity === "error" || severity === "warning")
        .map(([rule]) => `effect:${rule}`)

      const catalog = yield* load(`${packageDir}docs`)
      const missing = ["ts:type-error", ...reported].filter((id) => !catalog.entries.has(id))
      expect(missing).toEqual([])
      expect(reported).toContain("effect:floatingEffect")
    }).pipe(Effect.provide(platformLayer)))
})
