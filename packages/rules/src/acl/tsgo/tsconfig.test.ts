import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect"
import { TsconfigInvalid, TsconfigMissing } from "../../findings/index.ts"
import { filesLayer, processLayer } from "../../platform/testing/index.ts"
import { baseTsconfigFile } from "../engine/index.ts"
import { checkTsconfig, decodeShown, drift, isSolution, rootFiles, Shown, SOLUTION_REFUSED, toJson } from "./index.ts"
import type { Base, Chain } from "./index.ts"
import { showConfigRecordings } from "./testing/index.ts"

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

  it("noCheck: true is drift: it turns off type checking and the Effect diagnostics", () => {
    expect(messages(drift(shown({ strict: true, noUncheckedIndexedAccess: true, noCheck: true }), kept, base))).toEqual([
      "tsconfig.json sets noCheck, which turns off type checking and the Effect diagnostics. check runs tsc with --noCheck false."
    ])
    expect(drift(shown({ strict: true, noUncheckedIndexedAccess: true, noCheck: false }), kept, base)).toEqual([])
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

/** How tsc --listFilesOnly answers: the code and output it gives on its own, else the same as --showConfig. */
interface Listed {
  readonly code: number
  readonly stdout: string
}

/**
 * The fake platform for checkTsconfig: tsc --showConfig answers stdout (exit code), and so does --listFilesOnly unless
 * listed is given; the files are given, and node_modules/@standard/rules links to this package.
 */
const platform = (stdout: string, files: Record<string, string>, code = 0, listed?: Listed) =>
  Layer.mergeAll(
    processLayer((call) => ({ ...(call.args.includes("--listFilesOnly") && listed !== undefined ? listed : { code, stdout }), stderr: "" })),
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
      expect(yield* checkTsconfig(ROOT)).toEqual({
        findings: [],
        files: Option.some(["src/a.ts"]),
        unchecked: [],
        configs: ["tsconfig.json", "tsconfig.shared.json"]
      })
    }).pipe(Effect.provide(platform(showConfig, {
      [`${ROOT}/tsconfig.json`]: `{ "extends": "./tsconfig.shared.json", "include": ["src"] }`,
      [`${ROOT}/tsconfig.shared.json`]: `{\n  // the team's settings\n  "extends": "@standard/rules/tsconfig/base.json",\n}`,
      [`${INSTALLED}/tsconfig/base.json`]: BASE_TEXT
    }))))

  it.effect("a config that sets its own plugins replaces the base's entry", () =>
    Effect.gen(function*() {
      const { findings } = yield* checkTsconfig(ROOT)
      expect(messages(findings)).toEqual([expect.stringContaining("plugin entry is missing")])
    }).pipe(Effect.provide(platform(showConfig, {
      [`${ROOT}/tsconfig.json`]:
        `{ "extends": "@standard/rules/tsconfig/base.json", "compilerOptions": { "plugins": [] } }`,
      [`${INSTALLED}/tsconfig/base.json`]: BASE_TEXT
    }))))

  it.effect("a config that copies the base instead of extending it → doesn't extend", () =>
    Effect.gen(function*() {
      expect(messages((yield* checkTsconfig(ROOT)).findings)).toEqual([expect.stringContaining("doesn't extend")])
    }).pipe(Effect.provide(platform(showConfig, { [`${ROOT}/tsconfig.json`]: BASE_TEXT }))))

  it.effect("a solution-style config → Unsupported, with R11's message", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(checkTsconfig(ROOT))
      expect(error._tag).toBe("Unsupported")
      expect(error.message).toBe(SOLUTION_REFUSED)
    }).pipe(Effect.provide(platform(JSON.stringify({ compilerOptions: {}, references: [{ path: "./app" }] }), {}))))

  it.effect("when tsc can't show the config → TsconfigInvalid with tsc's error, so check stops instead of guessing", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(checkTsconfig(ROOT))
      expect(error).toBeInstanceOf(TsconfigInvalid)
      expect(error).toHaveProperty("errors", ["error TS5024: Compiler option 'strict' requires a value of type boolean."])
    }).pipe(Effect.provide(platform("error TS5024: Compiler option 'strict' requires a value of type boolean.", {
      [`${ROOT}/tsconfig.json`]: `{ "compilerOptions": { "strict": "yes" } }`
    }, 1))))

  it.effect("an error only --listFilesOnly reports, such as an unknown option → TsconfigInvalid, without the file list", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(checkTsconfig(ROOT))
      expect(error).toBeInstanceOf(TsconfigInvalid)
      expect(error).toHaveProperty("errors", ["tsconfig.json(3,24): error TS5023: Unknown compiler option 'bogusOpt'."])
    }).pipe(Effect.provide(platform(showConfig, {
      [`${ROOT}/tsconfig.json`]: `{ "extends": "@standard/rules/tsconfig/base.json", "compilerOptions": { "bogusOpt": true } }`,
      [`${INSTALLED}/tsconfig/base.json`]: BASE_TEXT
    }, 0, { code: 1, stdout: `tsconfig.json(3,24): error TS5023: Unknown compiler option 'bogusOpt'.\n${ROOT}/src/a.ts\n` }))))

  it.effect("no tsconfig.json → TsconfigMissing, before anything else runs on it", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(checkTsconfig(ROOT))
      expect(error).toBeInstanceOf(TsconfigMissing)
      expect(error).toHaveProperty("root", ROOT)
    }).pipe(Effect.provide(platform(`error TS5058: The specified path does not exist: '${ROOT}/tsconfig.json'.`, {}, 1))))

  it.effect("configs lists the project's own chain, not the package's base under node_modules", () =>
    Effect.gen(function*() {
      const { configs } = yield* checkTsconfig(ROOT)
      expect(configs).toEqual(["tsconfig.json", "config/ts.json"])
    }).pipe(Effect.provide(platform(showConfig, {
      [`${ROOT}/tsconfig.json`]: `{ "extends": "./config/ts.json" }`,
      [`${ROOT}/config/ts.json`]: `{ "extends": "@standard/rules/tsconfig/base.json" }`,
      [`${ROOT}/config/node_modules/@standard/rules/tsconfig/base.json`]: BASE_TEXT
    }))))
})

/** The JavaScript files checkTsconfig says tsc takes but doesn't type-check, for these files and compiler options. */
const uncheckedOf = (sources: Readonly<Record<string, string>>, compilerOptions: Readonly<Record<string, boolean>> = {}) =>
  checkTsconfig(ROOT).pipe(
    Effect.map((report) => report.unchecked),
    Effect.provide(platform(JSON.stringify({ compilerOptions, files: Object.keys(sources).map((file) => `./${file}`) }), {
      [`${ROOT}/tsconfig.json`]: `{ "extends": "@standard/rules/tsconfig/base.json" }`,
      [`${INSTALLED}/tsconfig/base.json`]: BASE_TEXT,
      ...Object.fromEntries(Object.entries(sources).map(([file, text]) => [`${ROOT}/${file}`, text]))
    }))
  )

describe("acl/tsgo checkTsconfig: JavaScript tsc takes but doesn't check (R20)", () => {
  it.effect("without checkJs, a JS file is checked only when its leading comments hold // @ts-check", () =>
    Effect.gen(function*() {
      expect(
        yield* uncheckedOf({
          "src/a.ts": "export const a = 1\n",
          "src/plain.js": "export const b = 1\n",
          "src/late.js": "export const c = 1 // @ts-check\n",
          "src/near.mjs": "// @ts-checked\nexport const d = 1\n",
          "src/first.js": "// @ts-check\nexport const e = 1\n",
          "src/shebang.cjs": "#!/usr/bin/env node\n\n// the tool's entry\n//@ts-check\nmodule.exports = {}\n",
          "src/doc.mjs": "/**\n * A plugin.\n */\n/// @ts-check\nexport default {}\n"
        })
      ).toEqual(["src/plain.js", "src/late.js", "src/near.mjs"])
    }))

  it.effect("with checkJs, every JS file tsc takes is checked", () =>
    Effect.gen(function*() {
      expect(yield* uncheckedOf({ "src/plain.js": "export const b = 1\n" }, { checkJs: true })).toEqual([])
    }))
})

describe("acl/tsgo --showConfig recordings", () => {
  it.effect("clean: every file under src, and no drift", () =>
    Effect.gen(function*() {
      const shownConfig = yield* decodeShown(showConfigRecordings.clean.stdout)
      expect(rootFiles(shownConfig)).toEqual(["src/billing/index.ts", "src/platform/index.ts"])
      const findings = drift(shownConfig, { extendsBase: true, effectPlugin: [PLUGIN] }, {
        compilerOptions: JSON.parse(toJson(BASE_TEXT)).compilerOptions,
        effectPlugin: [PLUGIN]
      })
      expect(findings).toEqual([])
    }))

  it.effect("tsconfig-drift: noUncheckedIndexedAccess turned off", () =>
    Effect.gen(function*() {
      const shownConfig = yield* decodeShown(showConfigRecordings["violations/tsconfig-drift"].stdout)
      const findings = drift(shownConfig, { extendsBase: true, effectPlugin: [PLUGIN] }, {
        compilerOptions: JSON.parse(toJson(BASE_TEXT)).compilerOptions,
        effectPlugin: [PLUGIN]
      })
      expect(messages(findings)).toEqual([
        "tsconfig.json turns off noUncheckedIndexedAccess, which @standard/rules/tsconfig/base.json turns on."
      ])
    }))

  it.effect("untyped-file: the excluded module's files are not among tsc's own", () =>
    Effect.gen(function*() {
      expect(rootFiles(yield* decodeShown(showConfigRecordings["violations/untyped-file"].stdout))).toEqual([
        "src/platform/index.ts"
      ])
    }))
})

const ShownJson = Schema.fromJsonString(Shown)

/**
 * Shown as tsgo writes it: --showConfig keeps only the compiler options it knows, so every compilerOptions key is an
 * option name (TypeScript 7.0.2 drops unknown keys such as "\t", "\\" and "notAnOption": probed 2026-12-04). The
 * arbitrary keeps to that because Node 24.13's own JSON.parse misreads a one-character escaped key ("\t", "\u0000")
 * as "\\" once it has parsed an object of the same shape with the key "\\" (Node 26 reads it right), which failed
 * this property (seed -3836230923538047) on keys tsgo never writes. Nested values keep any key: tsgo passes them on.
 */
const ShownByTsgo = Schema.Struct({
  ...Shown.fields,
  compilerOptions: Schema.optionalKey(Schema.Record(Schema.String.check(Schema.isPattern(/^[A-Za-z]+$/u)), Schema.Json))
})

describe("acl/tsgo --showConfig properties", () => {
  it.prop("the --showConfig Schema round-trips through JSON", { config: ShownByTsgo }, ({ config }) => {
    // Compared as JSON: the arbitrary can generate -0, which JSON writes as 0.
    const json = Schema.encodeSync(ShownJson)(config)
    expect(Schema.encodeSync(ShownJson)(Schema.decodeUnknownSync(ShownJson)(json))).toBe(json)
  })

  it.prop("any output decodes or fails with EngineFailed, never throws or dies", { stdout: Schema.String }, ({ stdout }) => {
    const exit = Effect.runSyncExit(decodeShown(stdout))
    if (Exit.isFailure(exit)) {
      expect(exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error._tag)).toEqual(["EngineFailed"])
    }
  })

  it.effect("a list where files should be is EngineFailed, naming --showConfig", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(decodeShown(`{ "files": "./src/a.ts" }`))
      expect(error._tag).toBe("EngineFailed")
      expect(error.message).toContain("unreadable tsc --showConfig output")
    }))
})
