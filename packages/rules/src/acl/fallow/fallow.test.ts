import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Ref, Schema } from "effect"
import { decode as decodeMap } from "../../map/index.ts"
import type { StandardMap } from "../../map/index.ts"
import type { EngineFailed } from "../../findings/index.ts"
import { Files } from "../../platform/index.ts"
import type { ProcessResult } from "../../platform/index.ts"
import { filesLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { decode, decodeEdges, make, Output, usedEdges } from "./index.ts"
import { edgesRecordings, recordings } from "./testing/index.ts"

const ROOT = "/fixture"
const packageDir = fileURLToPath(new URL("../../../", import.meta.url))

/** The part of a JSON Schema the base-config test walks: properties, and $ref into the definitions. */
interface SchemaNode {
  readonly $ref?: string
  readonly properties?: { readonly [key: string]: SchemaNode }
}
const SchemaNode: Schema.Codec<SchemaNode> = Schema.Struct({
  $ref: Schema.optionalKey(Schema.String),
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.suspend((): Schema.Codec<SchemaNode> => SchemaNode)))
})
const decodeConfigSchema = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
  $ref: Schema.optionalKey(Schema.String),
  properties: Schema.optionalKey(Schema.Record(Schema.String, SchemaNode)),
  $defs: Schema.optionalKey(Schema.Record(Schema.String, SchemaNode)),
  definitions: Schema.optionalKey(Schema.Record(Schema.String, SchemaNode))
})))

const isConfigObject = Schema.is(Schema.JsonObject)
const decodeConfig = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))

/** A fallow output with one health finding that exceeded the given limits. */
const healthOutput = (exceeded: string) =>
  JSON.stringify({
    kind: "combined",
    health: { findings: [{ path: "src/a.ts", name: "f", line: 1, col: 0, exceeded, cyclomatic: 25, cognitive: 20 }] }
  })

const EdgesConfig = Schema.fromJsonString(Schema.Struct({
  boundaries: Schema.Struct({ rules: Schema.Array(Schema.Struct({ allow: Schema.Array(Schema.String) })) })
}))
const rulesOf = (findings: ReadonlyArray<{ readonly engine: string; readonly rule: string }>) =>
  findings.map((finding) => `${finding.engine}:${finding.rule}`)

/** The rules fallow's findings come out as, for a health finding that exceeded the given limits. */
const healthRules = (exceeded: string) =>
  decode({ stdout: healthOutput(exceeded), stderr: "", code: 0 }).pipe(Effect.map(rulesOf))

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
        fix:
          "Move it into an existing module; if it is a tool config (*.config.*), to the project root or a workspace package's root, where it is exempt; or declare a new module for it in standard.json, which is a reviewed change to the map. If it is a tool config already at a package's root, pnpm-workspace.yaml has no packages: glob for that package, or a packages: glob check can't match; see --warnings."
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
          "Depend on an allowed module instead; if billing really needs ledger, add the edge to standard.json's mayUse, which is a reviewed change to the map."
      }])
    }))

  it.effect("map-test-reaches-internal gives one standard:forbidden-dependency on the test", () =>
    Effect.gen(function*() {
      const findings = yield* decode(recordings["violations/map-test-reaches-internal"])
      expect(rulesOf(findings)).toEqual(["standard:forbidden-dependency"])
      expect(findings[0]?.file).toBe("src/billing/billing.test.ts")
      expect(findings[0]?.message).toBe("A test in billing imports src/billing/internal.ts, which is internal to billing.")
    }))

  it.effect("map-spec-reaches-internal: a *.spec.ts test is in the test zone too, so the same finding", () =>
    Effect.gen(function*() {
      const findings = yield* decode(recordings["violations/map-spec-reaches-internal"])
      expect(rulesOf(findings)).toEqual(["standard:forbidden-dependency"])
      expect(findings[0]?.file).toBe("src/billing/billing.spec.ts")
      expect(findings[0]?.message).toBe("A test in billing imports src/billing/internal.ts, which is internal to billing.")
    }))

  it.effect("map-unmapped-config: root tool configs are in no module and pass; one in a subfolder is unmapped (R23)", () =>
    Effect.gen(function*() {
      const findings = yield* decode(recordings["violations/map-unmapped-config"])
      expect(findings.map((finding) => `${finding.engine}:${finding.rule} ${finding.file}`)).toEqual([
        "standard:unmapped-file tools/vite.config.ts"
      ])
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

})

describe("acl/fallow decode on recordings: messages and fixes", () => {
  it.effect("an aliased export's locations carry no path: the finding is on the item's own file, naming every alias", () =>
    Effect.gen(function*() {
      const findings = yield* decode(recordings["violations/fallow-duplicate-export-alias"])
      expect(findings).toEqual([expect.objectContaining({
        engine: "fallow",
        rule: "duplicate-export-alias",
        file: "src/billing/index.ts",
        line: 14,
        col: 10,
        severity: "warning",
        message: "One module exports one binding under two or more names: price, exported as price and oldPrice."
      })])
    }))

  it.effect("a rule with a hand-written doc gets no fix from fallow: the catalog gives the doc's", () =>
    Effect.gen(function*() {
      const [finding] = yield* decode(recordings["violations/fallow-unused-export"])
      expect(finding).toMatchObject({ file: "src/platform/index.ts", message: "Export is never imported: separator." })
      expect(finding?.fix).toBeUndefined()
      const aliased = yield* decode(recordings["violations/fallow-duplicate-export-alias"])
      expect(aliased.map((each) => each.fix)).toEqual([undefined])
    }))

  it.effect("any other rule's fix is fallow's first action that doesn't suppress or add to fallow's config", () =>
    Effect.gen(function*() {
      // The unused-export recording under an inherited rule's key: the same item and actions, as fallow:unused-type.
      const recorded = recordings["violations/fallow-unused-export"]
      const stdout = recorded.stdout.replace(`"unused_types":[],`, "").replace(`"unused_exports":[{`, `"unused_types":[{`)
      expect(stdout).not.toBe(recorded.stdout)
      const [finding] = yield* decode({ ...recorded, stdout })
      expect(finding).toMatchObject({ rule: "unused-type", fix: "Remove the unused export from the public API" })
    }))

  it.effect("CRAP is never a finding, though fallow names it in `exceeded`", () =>
    Effect.gen(function*() {
      expect(yield* healthRules("cognitive_crap")).toEqual(["fallow:high-cognitive-complexity"])
      expect(yield* healthRules("crap")).toEqual([])
    }))

  it.effect("fallow's cyclomatic limit is never a finding: oxlint's complexity is the only one, and cognitive stays fallow's", () =>
    Effect.gen(function*() {
      expect(yield* healthRules("cyclomatic")).toEqual([])
      expect(yield* healthRules("cyclomatic_crap")).toEqual([])
      expect(yield* healthRules("both")).toEqual(["fallow:high-cognitive-complexity"])
      expect(yield* healthRules("all")).toEqual(["fallow:high-cognitive-complexity"])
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
      expect(written.boundaries.coverage).toEqual({ requireAllFiles: true, allowUnmatched: ["*.config.{ts,mts,cts,js,mjs,cjs}"] })
      expect(written.boundaries.rules).toContainEqual({ from: "billing", allow: ["platform"] })
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("ctx.baseRef set → --changed-since passed", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      yield* engine.run({ root: ROOT, baseRef: "abc123" })
      const [call] = yield* Ref.get(yield* ProcessCalls)
      expect(call?.args.slice(-2)).toEqual(["--changed-since", "abc123"])
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("standard.json among ctx.files → the whole project: no --changed-since", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      yield* engine.run({ root: ROOT, files: ["src/billing/index.ts", "standard.json"], baseRef: "abc123" })
      const [call] = yield* Ref.get(yield* ProcessCalls)
      expect(call?.args).not.toContain("--changed-since")
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("a package.json among ctx.files, at the root or nested → the whole project: no --changed-since", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      yield* engine.run({ root: ROOT, files: ["package.json"], baseRef: "abc123" })
      yield* engine.run({ root: ROOT, files: ["packages/a/package.json"], baseRef: "abc123" })
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls.map((call) => call.args.includes("--changed-since"))).toEqual([false, false])
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("pnpm-workspace.yaml among ctx.files → the whole project: no --changed-since", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      yield* engine.run({ root: ROOT, files: ["pnpm-workspace.yaml"], baseRef: "abc123" })
      yield* engine.run({ root: ROOT, files: ["apps/web/pnpm-workspace.yaml"], baseRef: "abc123" })
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls.map((call) => call.args.includes("--changed-since"))).toEqual([false, true])
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("tsconfig.json or a config it extends among ctx.files → the whole project; another JSON file doesn't", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      const configs = ["tsconfig.json", "config/ts.json"]
      yield* engine.run({ root: ROOT, files: ["tsconfig.json"], baseRef: "abc123", configs })
      yield* engine.run({ root: ROOT, files: ["config/ts.json"], baseRef: "abc123", configs })
      yield* engine.run({ root: ROOT, files: ["config/other.json"], baseRef: "abc123", configs })
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls.map((call) => call.args.includes("--changed-since"))).toEqual([false, false, true])
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("a deleted file → the whole project, even when no other file changed", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      yield* engine.run({ root: ROOT, files: [], deleted: ["src/billing/bulk.ts"], baseRef: "abc123" })
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.args).not.toContain("--changed-since")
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
      const written = Schema.decodeUnknownSync(EdgesConfig)(yield* (yield* Files).read(`${ROOT}/.standard/fallow-edges.json`))
      expect(written.boundaries.rules.every((rule) => rule.allow.length === 0)).toBe(true)
    }).pipe(Effect.provide(fakes(() => edgesRecordings.clean))))
})

/** A fallow output with one boundary violation between the given zones. */
const boundaryOutput = (from: [string, string], to: [string, string]) => ({
  stdout: JSON.stringify({
    kind: "combined",
    check: {
      boundary_violations: [{ from_path: from[1], to_path: to[1], from_zone: from[0], to_zone: to[0], line: 1, col: 0 }]
    }
  }),
  stderr: "",
  code: 0
})

/** An edges-pass output (fallow architecture) with the same one violation. */
const edgesBetween = (from: [string, string], to: [string, string]) =>
  decodeEdges({ ...boundaryOutput(from, to), stdout: JSON.stringify(JSON.parse(boundaryOutput(from, to).stdout).check) })

describe("acl/fallow: the tool-config zone (P12)", () => {
  it.effect("a module importing a tool config → forbidden-dependency whose fix moves the code into a module, not mayUse", () =>
    Effect.gen(function*() {
      const [finding] = yield* decode(
        boundaryOutput(["web", "apps/web/src/index.ts"], ["~tool-configs", "apps/web/glue.config.ts"])
      )
      expect(finding?.rule).toBe("forbidden-dependency")
      expect(finding?.message).toBe("web imports apps/web/glue.config.ts, a tool config, which no module may import.")
      expect(finding?.fix).not.toContain("mayUse")
    }))

  it.effect("a tool config importing a module → forbidden-dependency on the config, whose fix doesn't widen mayUse", () =>
    Effect.gen(function*() {
      const [finding] = yield* decode(
        boundaryOutput(["~tool-configs", "apps/web/glue.config.ts"], ["platform", "src/platform/index.ts"])
      )
      expect(finding?.rule).toBe("forbidden-dependency")
      expect(finding?.file).toBe("apps/web/glue.config.ts")
      expect(finding?.fix).not.toContain("mayUse")
    }))

  it.effect("imports into or out of the tool-config zone are no edges of the map", () =>
    Effect.gen(function*() {
      expect(yield* edgesBetween(["web", "apps/web/src/index.ts"], ["~tool-configs", "apps/web/glue.config.ts"])).toEqual([])
      expect(yield* edgesBetween(["~tool-configs", "apps/web/glue.config.ts"], ["platform", "src/platform/index.ts"])).toEqual([])
    }))
})

describe("fallow's base config", () => {
  it("fallow/base.json uses only keys fallow's config schema knows (fallow ignores unknown ones silently)", () => {
    const require = createRequire(import.meta.url)
    const schema = decodeConfigSchema(readFileSync(require.resolve("fallow/schema.json"), "utf8"))
    const defs = schema.$defs ?? schema.definitions ?? {}
    const resolve = (node: SchemaNode): SchemaNode =>
      node.$ref === undefined ? node : resolve(defs[node.$ref.split("/").pop() ?? ""] ?? {})
    const unknown: Array<string> = []
    const walk = (value: Schema.JsonObject, node: SchemaNode, path: string): void => {
      for (const [key, child] of Object.entries(value)) {
        const known = resolve(node).properties?.[key]
        if (known === undefined) {
          unknown.push(`${path}${key}`)
        } else if (isConfigObject(child) && !Array.isArray(child)) {
          walk(child, known, `${path}${key}.`)
        }
      }
    }
    const base = decodeConfig(readFileSync(`${packageDir}fallow/base.json`, "utf8"))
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

describe("acl/fallow engine: workspace package roots", () => {
  it.effect("ctx.packageRoots → each package root's *.config.* is exempt in the written config", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      yield* engine.run({ root: ROOT, packageRoots: ["apps/ui"] })
      const written = JSON.parse(yield* (yield* Files).read(`${ROOT}/.standard/fallow.json`))
      expect(written.boundaries.coverage.allowUnmatched).toEqual([
        "*.config.{ts,mts,cts,js,mjs,cjs}",
        "apps/ui/*.config.{ts,mts,cts,js,mjs,cjs}"
      ])
    }).pipe(Effect.provide(fakes(() => recordings.clean))))
})

describe("acl/fallow: worktrees under the root", () => {
  it.effect("ctx.worktrees → each folder's <folder>/** in the written config's ignorePatterns; none → no ignorePatterns", () =>
    Effect.gen(function*() {
      const engine = yield* make(cleanMap)
      const files = yield* Files
      yield* engine.run({ root: ROOT, worktrees: ["wt", ".claude/worktrees/agent-x"] })
      expect(JSON.parse(yield* files.read(`${ROOT}/.standard/fallow.json`)).ignorePatterns).toEqual([
        "wt/**",
        ".claude/worktrees/agent-x/**"
      ])
      yield* engine.run({ root: ROOT })
      expect(JSON.parse(yield* files.read(`${ROOT}/.standard/fallow.json`))).not.toHaveProperty("ignorePatterns")
    }).pipe(Effect.provide(fakes(() => recordings.clean))))

  it.effect("usedEdges with worktrees → the edges config ignores each folder too; none → no ignorePatterns", () =>
    Effect.gen(function*() {
      const files = yield* Files
      yield* usedEdges(cleanMap, ROOT, ["wt"])
      expect(JSON.parse(yield* files.read(`${ROOT}/.standard/fallow-edges.json`)).ignorePatterns).toEqual(["wt/**"])
      yield* usedEdges(cleanMap, ROOT)
      expect(JSON.parse(yield* files.read(`${ROOT}/.standard/fallow-edges.json`))).not.toHaveProperty("ignorePatterns")
    }).pipe(Effect.provide(fakes(() => edgesRecordings.clean))))
})
