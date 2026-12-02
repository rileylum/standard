import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { filesLayer, processLayer } from "../../platform/testing/index.ts"
import { baseTsconfigFile } from "../engine/index.ts"
import { checkTsconfig, drift, isSolution, SOLUTION_REFUSED, toJson } from "./index.ts"
import type { Base, Chain } from "./index.ts"

const ROOT = "/project"
const PLUGIN = { name: "@effect/language-service", diagnosticSeverity: {} }

const base: Base = {
  compilerOptions: { strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true },
  effectPlugin: [PLUGIN]
}
const kept: Chain = { extendsBase: true, effectPlugin: [PLUGIN] }
const shown = (compilerOptions: Readonly<Record<string, boolean | string>>) => ({ compilerOptions, files: ["./src/a.ts"] })
const resolved = shown({ strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true })

const messages = (findings: ReadonlyArray<{ readonly message: string }>) => findings.map((finding) => finding.message)

describe("acl/tsgo toJson", () => {
  it("drops comments and trailing commas, but not inside strings", () => {
    const text = `{
      // a line comment
      "extends": "./a//b.json", /* a block comment */
      "include": ["src/,]", "lib",],
    }`
    expect(JSON.parse(toJson(text))).toEqual({ extends: "./a//b.json", include: ["src/,]", "lib"] })
  })
})

describe("acl/tsgo drift", () => {
  it("a config that extends the base and keeps it → nothing", () => {
    expect(drift(resolved, kept, base)).toEqual([])
  })

  it("each kind of drift is one standard:tsconfig-drift on tsconfig.json", () => {
    const findings = drift(
      shown({ strict: true, noUncheckedIndexedAccess: false, strictNullChecks: false, generateTrace: "./trace" }),
      { extendsBase: false, effectPlugin: [{ ...PLUGIN, diagnosticSeverity: { floatingEffect: "off" } }] },
      base
    )
    expect(findings.map((finding) => [finding.engine, finding.rule, finding.file, finding.severity])).toEqual(
      Array.from({ length: 5 }, () => ["standard", "tsconfig-drift", "tsconfig.json", "error"])
    )
    expect(messages(findings)).toEqual([
      "tsconfig.json doesn't extend @standard/rules/tsconfig/base.json, directly or through the configs it extends, so the standard's compiler settings aren't guaranteed.",
      "tsconfig.json turns off noUncheckedIndexedAccess, which @standard/rules/tsconfig/base.json turns on.",
      "tsconfig.json turns off strictNullChecks, which @standard/rules/tsconfig/base.json turns on.",
      `tsconfig.json's @effect/language-service plugin entry is [{"diagnosticSeverity":{"floatingEffect":"off"},"name":"@effect/language-service"}], not [{"diagnosticSeverity":{},"name":"@effect/language-service"}] as in @standard/rules/tsconfig/base.json, so the Effect diagnostics don't run as the standard sets them.`,
      "tsconfig.json sets generateTrace, which makes tsc write trace files wherever it points. check runs tsc without it."
    ])
  })

  it("strict: false and a plugins list without the Effect entry are drift too", () => {
    expect(messages(drift(shown({ strict: false, noUncheckedIndexedAccess: true }), { extendsBase: true, effectPlugin: [] }, base)))
      .toEqual([
        "tsconfig.json turns off strict, which @standard/rules/tsconfig/base.json turns on.",
        "tsconfig.json's @effect/language-service plugin entry is missing, not [{\"diagnosticSeverity\":{},\"name\":\"@effect/language-service\"}] as in @standard/rules/tsconfig/base.json, so the Effect diagnostics don't run as the standard sets them."
      ])
  })

  it("turning off an option that isn't a strict flag, or the same entry with its keys reordered → nothing", () => {
    const reordered = { diagnosticSeverity: {}, name: "@effect/language-service" }
    expect(drift(shown({ strict: true, noUncheckedIndexedAccess: true, skipLibCheck: false }), { extendsBase: true, effectPlugin: [reordered] }, base))
      .toEqual([])
  })
})

describe("acl/tsgo isSolution", () => {
  it("references and no files of its own → a solution-style config", () => {
    expect(isSolution({ compilerOptions: {}, references: [{ path: "./tsconfig.app.json" }] })).toBe(true)
    expect(isSolution({ references: [{ path: "./tsconfig.app.json" }], files: ["./src/a.ts"] })).toBe(false)
    expect(isSolution({ files: ["./src/a.ts"] })).toBe(false)
  })
})

const BASE_TEXT = readFileSync(baseTsconfigFile(), "utf8")

/** The package as a consumer's install links it, and its base config there. */
const INSTALLED = `${ROOT}/node_modules/@standard/rules`
const PACKAGE = baseTsconfigFile().replace(/\/tsconfig\/base\.json$/u, "")

/**
 * The fake platform for checkTsconfig: tsc --showConfig answers stdout (exit code), the files are given, and
 * node_modules/@standard/rules links to this package.
 */
const platform = (stdout: string, files: Record<string, string>, code = 0) =>
  Layer.mergeAll(
    processLayer(() => ({ code, stdout, stderr: "" })),
    filesLayer({ [baseTsconfigFile()]: BASE_TEXT, ...files }, { [INSTALLED]: PACKAGE })
  )

/** What tsc --showConfig prints for a project that keeps the real base's flags. */
const showConfig = JSON.stringify(shown({
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true
}))

describe("acl/tsgo checkTsconfig", () => {
  it.effect("follows extends through a relative config to the package's base under node_modules", () =>
    Effect.gen(function*() {
      expect(yield* checkTsconfig(ROOT)).toEqual([])
    }).pipe(Effect.provide(platform(showConfig, {
      [`${ROOT}/tsconfig.json`]: `{ "extends": "./tsconfig.shared.json", "include": ["src"] }`,
      [`${ROOT}/tsconfig.shared.json`]: `{\n  // the team's settings\n  "extends": "@standard/rules/tsconfig/base.json",\n}`,
      [`${INSTALLED}/tsconfig/base.json`]: BASE_TEXT
    }))))

  it.effect("a config that sets its own plugins replaces the base's entry", () =>
    Effect.gen(function*() {
      const findings = yield* checkTsconfig(ROOT)
      expect(messages(findings)).toEqual([expect.stringContaining("plugin entry is missing")])
    }).pipe(Effect.provide(platform(showConfig, {
      [`${ROOT}/tsconfig.json`]:
        `{ "extends": "@standard/rules/tsconfig/base.json", "compilerOptions": { "plugins": [] } }`,
      [`${INSTALLED}/tsconfig/base.json`]: BASE_TEXT
    }))))

  it.effect("a config that copies the base instead of extending it → doesn't extend", () =>
    Effect.gen(function*() {
      expect(messages(yield* checkTsconfig(ROOT))).toEqual([expect.stringContaining("doesn't extend")])
    }).pipe(Effect.provide(platform(showConfig, { [`${ROOT}/tsconfig.json`]: BASE_TEXT }))))

  it.effect("a solution-style config → Unsupported, with R11's message", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(checkTsconfig(ROOT))
      expect(error._tag).toBe("Unsupported")
      expect(error.message).toBe(SOLUTION_REFUSED)
    }).pipe(Effect.provide(platform(JSON.stringify({ compilerOptions: {}, references: [{ path: "./app" }] }), {}))))

  it.effect("when tsc can't show the config → nothing here (the tsc engine reports the error)", () =>
    Effect.gen(function*() {
      expect(yield* checkTsconfig(ROOT)).toEqual([])
    }).pipe(Effect.provide(platform("error TS5058: The specified path does not exist", {}, 1))))
})
