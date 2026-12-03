import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  decode,
  jsonSchema,
  missingEntries,
  missingModules,
  moduleCycles,
  renderConfig,
  toEdgesConfig,
  toFallowConfig,
  untypedFiles,
  zoneOwner
} from "./index.ts"
import type { StandardMap } from "./index.ts"

const repo = fileURLToPath(new URL("../../../../", import.meta.url))
const read = (path: string) => readFileSync(`${repo}${path}`, "utf8")

const cleanJson = read("fixtures/clean/standard.json")

const invalidText = (json: string) => Effect.flip(decode(json))
const invalid = (map: object) => invalidText(JSON.stringify(map))
const problems = (map: object) => invalid(map).pipe(Effect.map((error) => error.problems))

describe("map decode", () => {
  it.effect("reads clean's standard.json", () =>
    Effect.gen(function*() {
      expect(yield* decode(cleanJson)).toEqual({
        modules: {
          billing: { path: "src/billing", mayUse: ["platform"] },
          platform: { path: "src/platform", mayUse: [] }
        }
      })
    }))

  it.effect("a mayUse entry that names no declared module is MapInvalid", () =>
    Effect.gen(function*() {
      const error = yield* invalid({ modules: { billing: { path: "src/billing", mayUse: ["ledger"] } } })
      expect(error._tag).toBe("MapInvalid")
      expect(error.problems).toEqual(["billing.mayUse names ledger, which is not a declared module"])
    }))

  it.effect("a self-edge is MapInvalid", () =>
    Effect.gen(function*() {
      const error = yield* invalid({ modules: { billing: { path: "src/billing", mayUse: ["billing"] } } })
      expect(error.problems).toEqual(["billing lists itself in mayUse"])
    }))

  it.effect("a module inside another, or two with one path, is MapInvalid", () =>
    Effect.gen(function*() {
      const nested = yield* invalid({
        modules: { acl: { path: "src/acl", mayUse: [] }, tsgo: { path: "src/acl/tsgo", mayUse: [] } }
      })
      expect(nested.problems).toEqual(["tsgo (src/acl/tsgo) is inside acl (src/acl)"])
      const same = yield* invalid({ modules: { a: { path: "src/x", mayUse: [] }, b: { path: "src/x", mayUse: [] } } })
      expect(same.problems).toEqual(["a and b have the same path src/x"])
    }))

  it.effect("an entry outside its module's folder, or on a file module, is MapInvalid", () =>
    Effect.gen(function*() {
      const outside = yield* invalid({ modules: { oxlint: { path: "oxlint", mayUse: [], entries: ["src/x.ts"] } } })
      expect(outside.problems).toEqual(["oxlint.entries has src/x.ts, which is not inside oxlint/"])
      const file = yield* invalid({ modules: { main: { path: "src/main.ts", mayUse: [], entries: ["src/main.ts/x.js"] } } })
      expect(file.problems).toEqual(["main.entries has src/main.ts/x.js, which is not inside src/main.ts/"])
      expect((yield* invalid({ modules: { oxlint: { path: "oxlint", mayUse: [], entries: ["oxlint/../x.js"] } } }))._tag)
        .toBe("MapInvalid")
    }))

  it.effect("an entry with a glob is MapInvalid, saying to list each file (R12)", () =>
    Effect.gen(function*() {
      for (const entry of ["oxlint/plugins/*/index.js", "oxlint/gen?.ts", "oxlint/{a,b}.js"]) {
        const error = yield* invalid({ modules: { oxlint: { path: "oxlint", mayUse: [], entries: [entry] } } })
        expect(error.problems).toEqual([
          "modules.oxlint.entries: An entry is one file relative to the project root, inside the module's folder, written like oxlint/preset.js: no globs (*, ?, {}), no ./ or ../, and no leading or trailing /. List each file on its own."
        ])
      }
    }))

  it("missingEntries names each entry that isn't a file git sees, and nothing when all are (R12)", () => {
    const map: StandardMap = {
      modules: {
        oxlint: { path: "oxlint", mayUse: [], entries: ["oxlint/preset.js", "oxlint/gone.js"] },
        scripts: { path: "scripts", mayUse: [], entries: ["scripts/plugins"] }
      }
    }
    expect(missingEntries(map, ["oxlint/preset.js", "scripts/plugins/a.js"])).toEqual([
      "oxlint.entries has oxlint/gone.js, which is not a file in the project. An entry names one file that exists; fix the path or remove the entry.",
      "scripts.entries has scripts/plugins, which is not a file in the project. An entry names one file that exists; fix the path or remove the entry."
    ])
    expect(missingEntries(map, ["oxlint/preset.js", "oxlint/gone.js", "scripts/plugins"])).toEqual([])
  })

  it.effect("bad JSON, a missing field, a glob or ../ in a path, '~' in a name and an unknown key are MapInvalid", () =>
    Effect.gen(function*() {
      expect((yield* invalidText("{"))._tag).toBe("MapInvalid")
      for (
        const json of [
          { modules: { billing: { path: "src/billing" } } },
          { modules: { billing: { path: "src/*", mayUse: [] } } },
          { modules: { billing: { path: "../src/billing", mayUse: [] } } },
          { modules: { billing: { path: "./src/billing", mayUse: [] } } },
          { modules: { billing: { path: "src/billing/", mayUse: [] } } },
          { modules: { "billing~test": { path: "src/billing", mayUse: [] } } },
          { modules: {}, module: {} }
        ]
      ) {
        expect((yield* invalid(json))._tag).toBe("MapInvalid")
      }
    }))
})

describe("decode's messages", () => {
  it.effect("say where the problem is and how to fix it, in standard.json's terms", () =>
    Effect.gen(function*() {
      expect(yield* problems({ modules: { billing: { path: "src/billing/", mayUse: [] } } })).toEqual([
        "modules.billing.path: A module path is a folder (or one source file) relative to the project root, written " +
        "like src/billing: no globs, no ./ or ../, and no leading or trailing /. Fix the path."
      ])
      expect((yield* problems({ modules: { "billing~test": { path: "src/billing", mayUse: [] } } }))[0]).toMatch(
        /^"billing~test" is not a valid module name\. .*Rename the module\.$/u
      )
      expect(yield* problems({ modules: { billing: { path: "src/billing" } } })).toEqual([
        'modules.billing.mayUse is missing. Every module needs path and mayUse ("mayUse": [] when it uses nothing).'
      ])
      expect((yield* problems({ modules: { billing: { path: "src/billing", mayUse: [], uses: [] } } }))[0]).toMatch(
        /^modules\.billing\.uses is not a field standard\.json knows\./u
      )
      expect((yield* invalidText("{")).problems).toEqual(["standard.json is not valid JSON. Fix its syntax."])
    }))
})

const cycleMessage = (cycle: string) =>
  `standard.json lets modules depend on each other in a cycle: ${cycle}. Modules may not form cycles.`

describe("moduleCycles", () => {
  it("billing ⇄ platform → one standard:module-cycle on standard.json naming the cycle's path", () => {
    const map: StandardMap = {
      modules: {
        billing: { path: "src/billing", mayUse: ["platform"] },
        platform: { path: "src/platform", mayUse: ["billing"] }
      }
    }
    expect(moduleCycles(map)).toEqual([{
      engine: "standard",
      rule: "module-cycle",
      file: "standard.json",
      severity: "error",
      message: cycleMessage("billing → platform → billing")
    }])
  })

  it("a longer cycle is reported once, walked from its first module; modules outside it are not named", () => {
    const map: StandardMap = {
      modules: {
        a: { path: "src/a", mayUse: ["b"] },
        b: { path: "src/b", mayUse: ["c", "shared"] },
        c: { path: "src/c", mayUse: ["a"] },
        main: { path: "src/main.ts", mayUse: ["a"] },
        shared: { path: "src/shared", mayUse: [] }
      }
    }
    expect(moduleCycles(map).map((finding) => finding.message)).toEqual([cycleMessage("a → b → c → a")])
  })

  it("an acyclic map, clean's included → []", () => {
    const map: StandardMap = {
      modules: {
        billing: { path: "src/billing", mayUse: ["ledger", "platform"] },
        ledger: { path: "src/ledger", mayUse: ["platform"] },
        platform: { path: "src/platform", mayUse: [] }
      }
    }
    expect(moduleCycles(map)).toEqual([])
  })
})

describe("untypedFiles (R17)", () => {
  it.effect("untyped-file: the excluded billing module's file is untyped; clean's list leaves none out", () =>
    Effect.gen(function*() {
      const map = yield* decode(cleanJson)
      const seen = ["package.json", "src/billing/index.ts", "src/platform/index.ts", "standard.json", "tsconfig.json"]
      expect(untypedFiles(map, seen, ["src/platform/index.ts"])).toEqual([{
        engine: "standard",
        rule: "untyped-file",
        file: "src/billing/index.ts",
        severity: "error",
        message: "src/billing/index.ts is in module billing, but tsconfig.json leaves it out, so TypeScript and the Effect diagnostics don't check it."
      }])
      expect(untypedFiles(map, seen, ["src/billing/index.ts", "src/platform/index.ts"])).toEqual([])
    }))

  it.effect("TS and JS files in modules count, file modules too; TSX, node_modules and files outside modules don't", () =>
    Effect.gen(function*() {
      const map = yield* decode(cleanJson)
      const withMain: StandardMap = { modules: { ...map.modules, main: { path: "src/main.ts", mayUse: ["billing"] } } }
      const seen = [
        "src/main.ts",
        "src/billing/a.mts",
        "src/billing/b.cjs",
        "src/billing/types.d.ts",
        "src/billing/view.tsx",
        "src/billing/node_modules/x/index.js",
        "src/billing/README.md",
        "scripts/build.ts"
      ]
      const found = untypedFiles(withMain, seen, [])
      expect(found.map((finding) => finding.file)).toEqual([
        "src/billing/a.mts",
        "src/billing/b.cjs",
        "src/billing/types.d.ts",
        "src/main.ts"
      ])
      expect(found[1]?.message).toBe(
        "src/billing/b.cjs is in module billing, but tsconfig.json leaves it out, so TypeScript and the Effect diagnostics don't check it. TypeScript takes JavaScript files only with allowJs."
      )
    }))
})

describe("missingModules", () => {
  it.effect("map-missing-module gives one finding for ledger", () =>
    Effect.gen(function*() {
      const map = yield* decode(read("fixtures/violations/map-missing-module/standard.json"))
      const files = ["package.json", "src/billing/index.ts", "src/platform/index.ts", "standard.json"]
      expect(missingModules(map, files)).toEqual([{
        engine: "standard",
        rule: "missing-module",
        file: "standard.json",
        severity: "error",
        message: "ledger is declared but src/ledger/ does not exist.",
        fix: "Remove ledger from standard.json, or restore the folder."
      }])
    }))

  it.effect("clean's map against clean's files gives none; a file module is matched exactly", () =>
    Effect.gen(function*() {
      const map = yield* decode(cleanJson)
      expect(missingModules(map, ["src/billing/index.ts", "src/platform/index.ts"])).toEqual([])
      const withMain: StandardMap = { modules: { ...map.modules, main: { path: "src/main.ts", mayUse: ["billing"] } } }
      const missing = missingModules(withMain, ["src/billing/index.ts", "src/platform/index.ts", "src/main.tsx"])
      expect(missing.map((finding) => finding.message)).toEqual(["main is declared but src/main.ts does not exist."])
    }))
})

/** The config P1 and the fallow-boundaries spike call for, written out for clean's map. */
const cleanConfig = {
  extends: ["npm:@standard/rules/fallow/base.json"],
  entry: ["src/billing/**/*.test.ts", "src/platform/**/*.test.ts"],
  boundaries: {
    zones: [
      { name: "billing~test", patterns: ["src/billing/**/*.test.ts"] },
      { name: "billing~testing", patterns: ["src/billing/testing/**"] },
      { name: "billing", patterns: ["src/billing/**"], publicFiles: ["src/billing/index.ts", "src/billing/index.js"] },
      { name: "platform~test", patterns: ["src/platform/**/*.test.ts"] },
      { name: "platform~testing", patterns: ["src/platform/testing/**"] },
      { name: "platform", patterns: ["src/platform/**"], publicFiles: ["src/platform/index.ts", "src/platform/index.js"] }
    ],
    rules: [
      { from: "billing~test", allow: ["billing", "billing~testing", "platform", "platform~testing"] },
      { from: "billing~testing", allow: ["billing", "platform", "platform~testing"] },
      { from: "billing", allow: ["platform"] },
      { from: "platform~test", allow: ["platform", "platform~testing"] },
      { from: "platform~testing", allow: ["platform"] },
      { from: "platform", allow: [] }
    ],
    coverage: { requireAllFiles: true }
  }
}

const bigger: StandardMap = {
  modules: {
    main: { path: "src/main.ts", mayUse: ["billing"] },
    billing: { path: "src/billing", mayUse: ["ledger", "main"] },
    ledger: { path: "src/ledger", mayUse: [] }
  }
}

describe("toFallowConfig", () => {
  it.effect("clean's map gives the expected config", () =>
    Effect.gen(function*() {
      expect(toFallowConfig(yield* decode(cleanJson))).toEqual(cleanConfig)
    }))

  it.effect("generating twice, or from the same map with its keys reordered, gives byte-identical output", () =>
    Effect.gen(function*() {
      const map = yield* decode(cleanJson)
      const reordered = yield* decode(JSON.stringify({ modules: { platform: map.modules.platform, billing: map.modules.billing } }))
      const first = renderConfig(toFallowConfig(map))
      expect(renderConfig(toFallowConfig(map))).toBe(first)
      expect(renderConfig(toFallowConfig(reordered))).toBe(first)
      expect(first.endsWith("}\n")).toBe(true)
    }))

  it("every zone has a rule, since a zone without one is allow-all", () => {
    const { boundaries } = toFallowConfig(bigger)
    expect(boundaries.rules.map((rule) => rule.from)).toEqual(boundaries.zones.map((zone) => zone.name))
  })
})

describe("toFallowConfig: zones, entries and lifted folders", () => {
  it("each test and testing/ zone comes before its module's zone, since the first matching zone wins", () => {
    const names = toFallowConfig(bigger).boundaries.zones.map((zone) => zone.name)
    for (const module of ["billing", "ledger"]) {
      expect(names.indexOf(`${module}~test`)).toBeLessThan(names.indexOf(module))
      expect(names.indexOf(`${module}~testing`)).toBeLessThan(names.indexOf(module))
    }
  })

  it("a file module is one zone and an entry, and has no testing/ zone to reference", () => {
    const config = toFallowConfig(bigger)
    expect(config.entry).toContain("src/main.ts")
    expect(config.boundaries.zones).toContainEqual({ name: "main", patterns: ["src/main.ts"] })
    expect(config.boundaries.rules).toContainEqual({ from: "main", allow: ["billing"] })
    expect(config.boundaries.rules).toContainEqual({
      from: "billing~test",
      allow: ["billing", "billing~testing", "ledger", "main", "ledger~testing"]
    })
    expect(config.boundaries.zones.map((zone) => zone.name)).not.toContain("main~testing")
  })

  it("tests may use their own module, the modules it may use, their testing/, and the module at test/support (P15)", () => {
    const withSupport: StandardMap = {
      modules: { ...bigger.modules, support: { path: "test/support", mayUse: ["ledger"] } }
    }
    const rules = toFallowConfig(withSupport).boundaries.rules
    expect(rules).toContainEqual({
      from: "billing~test",
      allow: ["billing", "billing~testing", "ledger", "main", "ledger~testing", "support"]
    })
    expect(rules).toContainEqual({ from: "ledger~test", allow: ["ledger", "ledger~testing", "support"] })
    expect(rules).toContainEqual({ from: "support~test", allow: ["support", "support~testing", "ledger", "ledger~testing"] })
    // The module itself, and its testing/ helpers, stay as they were: P15 widens tests only.
    expect(rules).toContainEqual({ from: "billing", allow: ["ledger", "main"] })
    expect(rules).toContainEqual({ from: "billing~testing", allow: ["billing", "ledger", "main", "ledger~testing"] })
  })

  it("a module's entries are fallow entry points, after its tests, and never public files", () => {
    const withEntries: StandardMap = {
      modules: { ...bigger.modules, oxlint: { path: "oxlint", mayUse: [], entries: ["oxlint/plugins/standard/index.js", "oxlint/gen.ts"] } }
    }
    expect(toFallowConfig(withEntries).entry).toEqual([
      "src/billing/**/*.test.ts",
      "src/ledger/**/*.test.ts",
      "src/main.ts",
      "oxlint/**/*.test.ts",
      "oxlint/plugins/standard/index.js",
      "oxlint/gen.ts"
    ])
    expect(toFallowConfig(withEntries).boundaries.zones).toContainEqual({
      name: "oxlint",
      patterns: ["oxlint/**"],
      publicFiles: ["oxlint/index.ts", "oxlint/index.js"]
    })
  })

  it("a module under a folder fallow skips by default is brought back; other maps have no ignorePatterns", () => {
    const covered: StandardMap = {
      modules: {
        ...bigger.modules,
        coverage: { path: "test/coverage", mayUse: [] },
        built: { path: "build/main.ts", mayUse: [] }
      }
    }
    expect(toFallowConfig(covered).ignorePatterns).toEqual(["!build/main.ts", "!test/coverage/**"])
    expect(toEdgesConfig(covered).ignorePatterns).toEqual(["!build/main.ts", "!test/coverage/**"])
    expect(Object.keys(toFallowConfig(bigger))).not.toContain("ignorePatterns")
  })

  it("the edges config has the same zones and every allow list empty", () => {
    const rules = toFallowConfig(bigger)
    const edges = toEdgesConfig(bigger)
    expect(edges.boundaries.zones).toEqual(rules.boundaries.zones)
    expect(edges.entry).toEqual(rules.entry)
    expect(edges.boundaries.rules.map((rule) => rule.from)).toEqual(rules.boundaries.rules.map((rule) => rule.from))
    expect(edges.boundaries.rules.every((rule) => rule.allow.length === 0)).toBe(true)
  })

  it("zoneOwner reads a generated zone name back", () => {
    expect(zoneOwner("billing")).toEqual({ module: "billing", part: "module" })
    expect(zoneOwner("billing~test")).toEqual({ module: "billing", part: "test" })
    expect(zoneOwner("acl/fallow~testing")).toEqual({ module: "acl/fallow", part: "testing" })
  })
})

describe("the shipped JSON Schema", () => {
  it("schema/standard.schema.json is the map Schema's JSON Schema", () => {
    expect(read("packages/rules/schema/standard.schema.json")).toBe(jsonSchema())
  })
})
