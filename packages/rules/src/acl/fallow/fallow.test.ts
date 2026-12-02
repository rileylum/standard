import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Ref, Schema } from "effect"
import { generate, outputDir, readRegistry } from "../../../fallow/gen-docs.ts"
import { load } from "../../catalog/index.ts"
import { decode as decodeMap, type StandardMap } from "../../map/index.ts"
import type { EngineFailed } from "../../findings/index.ts"
import { Files, layer as platformLayer, type ProcessResult } from "../../platform/index.ts"
import { filesLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { CHECK_KINDS, decode, decodeEdges, make, Output, RULE_IDS, usedEdges } from "./index.ts"
import { edgesRecordings, recordings } from "./testing/index.ts"

const ROOT = "/fixture"
const packageDir = fileURLToPath(new URL("../../../", import.meta.url))
const rulesOf = (findings: ReadonlyArray<{ readonly engine: string; readonly rule: string }>) =>
  findings.map((finding) => `${finding.engine}:${finding.rule}`)

describe("acl/fallow decode on recordings", () => {
  it.effect("clean and map-missing-module give no findings", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings.clean)).toEqual([])
      expect(yield* decode(recordings["violations/map-missing-module"])).toEqual([])
    }))

  it.effect("map-unmapped-folder gives one standard:unmapped-file naming the folder", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings["violations/map-unmapped-folder"])).toEqual([{
        engine: "standard",
        rule: "unmapped-file",
        file: "src/reports/summary.ts",
        severity: "error",
        message: "src/reports/ is in no module.",
        fix: "Move it into an existing module; a new module needs a map slice in the design."
      }])
    }))

  it.effect("map-forbidden-import gives one standard:forbidden-dependency naming both modules", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings["violations/map-forbidden-import"])).toEqual([{
        engine: "standard",
        rule: "forbidden-dependency",
        file: "src/billing/index.ts",
        line: 2,
        col: 10,
        severity: "error",
        message: "billing imports ledger, which standard.json does not allow.",
        fix:
          "Depend on an allowed module instead; if billing really needs ledger, the design must add the edge in a map slice."
      }])
    }))

  it.effect("map-test-reaches-internal gives one standard:forbidden-dependency on the test", () =>
    Effect.gen(function*() {
      const findings = yield* decode(recordings["violations/map-test-reaches-internal"])
      expect(rulesOf(findings)).toEqual(["standard:forbidden-dependency"])
      expect(findings[0]?.file).toBe("src/billing/billing.test.ts")
      expect(findings[0]?.message).toBe("A test in billing imports src/billing/internal.ts, which is internal to billing.")
    }))

  it.effect("each fallow fixture gives exactly its rule", () =>
    Effect.gen(function*() {
      expect(rulesOf(yield* decode(recordings["violations/fallow-high-cognitive-complexity"]))).toEqual([
        "fallow:high-cognitive-complexity"
      ])
      expect(rulesOf(yield* decode(recordings["violations/fallow-unused-export"]))).toEqual(["fallow:unused-export"])
      // One finding per copy, so each file's baseline count covers its own copy.
      expect(rulesOf(yield* decode(recordings["violations/fallow-code-duplication"]))).toEqual([
        "fallow:code-duplication",
        "fallow:code-duplication"
      ])
    }))

  it.effect("a finding's fix is fallow's first action that doesn't suppress or add to fallow's config", () =>
    Effect.gen(function*() {
      const [finding] = yield* decode(recordings["violations/fallow-unused-export"])
      expect(finding).toMatchObject({
        file: "src/platform/index.ts",
        message: "Export is never imported: separator.",
        fix: "Remove the unused export from the public API"
      })
    }))

  it.effect("CRAP is never a finding, though fallow names it in `exceeded`", () =>
    Effect.gen(function*() {
      const health = (exceeded: string) =>
        JSON.stringify({
          kind: "combined",
          health: { findings: [{ path: "src/a.ts", name: "f", line: 1, col: 0, exceeded, cyclomatic: 25, cognitive: 20 }] }
        })
      const rules = (exceeded: string) =>
        decode({ stdout: health(exceeded), stderr: "", code: 0 }).pipe(Effect.map(rulesOf))
      expect(yield* rules("cognitive_crap")).toEqual(["fallow:high-cognitive-complexity"])
      expect(yield* rules("crap")).toEqual([])
      expect(yield* rules("all")).toEqual(["fallow:high-cognitive-complexity", "fallow:high-cyclomatic-complexity"])
    }))

  it.effect("exit 2 with fallow's config error is EngineFailed carrying its message", () =>
    Effect.gen(function*() {
      const stdout = JSON.stringify({ error: true, message: "npm package '@standard/rules' not found", exit_code: 2 })
      const error = yield* Effect.flip(decode({ stdout, stderr: "", code: 2 }))
      expect(error._tag).toBe("EngineFailed")
      expect(error.message).toContain("npm package '@standard/rules' not found")
    }))
})

describe("acl/fallow edges on recordings", () => {
  it.effect("each real module-to-module import is one edge; tests and testing/ are not uses", () =>
    Effect.gen(function*() {
      expect(yield* decodeEdges(edgesRecordings.clean)).toEqual([{ from: "billing", to: "platform" }])
      expect(yield* decodeEdges(edgesRecordings["violations/map-forbidden-import"])).toEqual([
        { from: "billing", to: "ledger" },
        { from: "billing", to: "platform" }
      ])
      const violation = { from_path: "a", to_path: "b", line: 1, col: 0 }
      const stdout = JSON.stringify({
        boundary_violations: [
          { ...violation, from_zone: "billing~test", to_zone: "ledger" },
          { ...violation, from_zone: "billing~testing", to_zone: "ledger" },
          { ...violation, from_zone: "billing", to_zone: "ledger~testing" }
        ]
      })
      expect(yield* decodeEdges({ stdout, stderr: "", code: 1 })).toEqual([{ from: "billing", to: "ledger" }])
    }))
})

const OutputJson = Schema.fromJsonString(Output)

describe("acl/fallow properties", () => {
  it.prop("the output Schema round-trips through JSON", { output: Output }, ({ output }) => {
    const json = Schema.encodeSync(OutputJson)(output)
    expect(Schema.encodeSync(OutputJson)(Schema.decodeUnknownSync(OutputJson)(json))).toBe(json)
  })

  it.prop(
    "any output decodes or fails with EngineFailed, never throws or dies",
    { stdout: Schema.String, code: Schema.Int },
    ({ code, stdout }) => {
      const runs: ReadonlyArray<(result: ProcessResult) => Effect.Effect<unknown, EngineFailed>> = [decode, decodeEdges]
      for (const run of runs) {
        const exit = Effect.runSyncExit(run({ stdout, stderr: "", code }))
        if (Exit.isFailure(exit)) {
          expect(exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error._tag)).toEqual([
            "EngineFailed"
          ])
        }
      }
    }
  )
})

const cleanMap: StandardMap = {
  modules: {
    billing: { path: "src/billing", mayUse: ["platform"] },
    platform: { path: "src/platform", mayUse: [] }
  }
}

const fakes = (respond: Parameters<typeof processLayer>[0]) =>
  Layer.mergeAll(processLayer(respond), filesLayer({}))

describe("acl/fallow engine", () => {
  it.effect("writes the generated config, then runs this package's fallow on it", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      expect(yield* engine.run({ root: ROOT })).toEqual([])
      expect(yield* Ref.get(yield* ProcessCalls)).toEqual([{
        cmd: "fallow",
        args: ["-c", ".standard/fallow.json", "--format", "json", "--quiet", "--no-cache"],
        cwd: ROOT,
        bin: { pkg: "fallow", bin: "fallow" }
      }])
      const written = JSON.parse(yield* (yield* Files).read(`${ROOT}/.standard/fallow.json`))
      expect(written.boundaries.coverage).toEqual({ requireAllFiles: true })
      expect(written.boundaries.rules).toContainEqual({ from: "billing", allow: ["platform"] })
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("ctx.baseRef set → --changed-since passed", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      yield* engine.run({ root: ROOT, baseRef: "abc123" })
      const [call] = yield* Ref.get(yield* ProcessCalls)
      expect(call?.args.slice(-2)).toEqual(["--changed-since", "abc123"])
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("ctx.files = [] → no findings, and fallow isn't run", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      expect(yield* engine.run({ root: ROOT, files: [] })).toEqual([])
      expect(yield* Ref.get(yield* ProcessCalls)).toEqual([])
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("usedEdges writes the edges config and runs fallow architecture on it, never narrowed", () =>
    Effect.gen(function*() {
      expect(yield* usedEdges(cleanMap, ROOT)).toEqual([{ from: "billing", to: "platform" }])
      expect((yield* Ref.get(yield* ProcessCalls)).map((call) => call.args)).toEqual([
        ["architecture", "-c", ".standard/fallow-edges.json", "--format", "json", "--quiet", "--no-cache"]
      ])
      const written = JSON.parse(yield* (yield* Files).read(`${ROOT}/.standard/fallow-edges.json`))
      expect(written.boundaries.rules.every((rule: { allow: Array<string> }) => rule.allow.length === 0)).toBe(true)
    }).pipe(Effect.provide(fakes(() => edgesRecordings.clean))))
})

describe("fallow's catalog entries and base config", () => {
  it.effect("every rule the engine can report has a catalog entry", () =>
    Effect.gen(function*() {
      const catalog = yield* load(`${packageDir}docs`)
      expect(RULE_IDS.filter((id) => !catalog.entries.has(id))).toEqual([])
    }).pipe(Effect.provide(platformLayer)))

  it("re-running fallow/gen-docs.ts changes no file", () => {
    for (const [name, content] of generate(readRegistry())) {
      expect(readFileSync(`${outputDir}${name}`, "utf8"), name).toBe(content)
    }
  })

  it("CHECK_KINDS is fallow's issue registry: every result key, its id and its description", () => {
    const fromRegistry = Object.fromEntries(
      readRegistry().flatMap((entry) => {
        const key = (entry as { readonly result_key?: string | null }).result_key
        return key === null || key === undefined || key.startsWith("boundary_") && key !== "boundary_call_violations"
          ? []
          : [[key, { id: entry.id, description: entry.description }]]
      })
    )
    expect(CHECK_KINDS).toEqual(fromRegistry)
  })

  it("fallow/base.json uses only keys fallow's config schema knows (fallow ignores unknown ones silently)", () => {
    const require = createRequire(import.meta.url)
    interface Node {
      readonly $ref?: string
      readonly properties?: Record<string, Node>
    }
    const schema = JSON.parse(readFileSync(require.resolve("fallow/schema.json"), "utf8")) as Node & {
      readonly $defs?: Record<string, Node>
      readonly definitions?: Record<string, Node>
    }
    const defs = schema.$defs ?? schema.definitions ?? {}
    const resolve = (node: Node): Node => node.$ref === undefined ? node : resolve(defs[node.$ref.split("/").pop() ?? ""] ?? {})
    const unknown: Array<string> = []
    const walk = (value: unknown, node: Node, path: string): void => {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return
      for (const [key, child] of Object.entries(value)) {
        const known = resolve(node).properties?.[key]
        if (known === undefined) unknown.push(`${path}${key}`)
        else walk(child, known, `${path}${key}.`)
      }
    }
    const base: unknown = JSON.parse(readFileSync(`${packageDir}fallow/base.json`, "utf8"))
    walk(base, schema, "")
    expect(unknown).toEqual([])
    expect(base).toMatchObject({ rules: { "complexity-crap": "off" }, health: { maxCognitive: 15 } })
  })
})

describe("clean's map", () => {
  it.effect("is the map the engine tests use", () =>
    Effect.gen(function*() {
      const json = readFileSync(fileURLToPath(new URL("../../../../../fixtures/clean/standard.json", import.meta.url)), "utf8")
      expect(yield* decodeMap(json)).toEqual(cleanMap)
    }))
})
