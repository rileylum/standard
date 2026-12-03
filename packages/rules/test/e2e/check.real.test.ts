import { readdirSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import {
  append,
  check,
  commitAll,
  copyFixture,
  findingsOf,
  fixturesDir,
  git,
  read,
  realLayer,
  rulesOf,
  write
} from "../support/index.ts"
import type { Finding, Run } from "../support/index.ts"

/**
 * The check binary, end to end, on fixture copies in temp git repos: each fixture's verdict, baselines and
 * --affected. The runs that stop with exit 2 are in stops.real.test.ts.
 */

/** Adds an exported function to the baseline fixture's legacy.ts and re-exports it from billing's entry, so it's used. */
const addLegacy = (root: string, name: string, code: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const entry = `${root}/src/billing/index.ts`
    yield* append(root, "src/billing/legacy.ts", code)
    const text = yield* fs.readFileString(entry)
    yield* fs.writeFileString(entry, text.replace("export { charge, refund }", `export { charge, refund, ${name} }`))
  }).pipe(Effect.orDie)

/** A module over 400 lines (max-lines skips blanks and comments, so every line is code). */
const longModule = (name: string): string =>
  [
    `/** ${name}: a long list of codes. */`,
    `export const ${name}: ReadonlyArray<number> = [`,
    ...Array.from({ length: 420 }, (_, i) => `  ${(i + 1) * (name.length + 3)},`),
    "]",
    ""
  ].join("\n")

/** Each violation fixture and the one rule it must give (this design's conventions: exactly that rule). */
const VIOLATIONS = {
  "edges-unused": "standard:unused-dependency",
  "effect-floatingEffect": "effect:floatingEffect",
  "fallow-code-duplication": "fallow:code-duplication",
  "fallow-duplicate-export-alias": "fallow:duplicate-export-alias",
  "fallow-high-cognitive-complexity": "fallow:high-cognitive-complexity",
  "fallow-unused-export": "fallow:unused-export",
  "ignored-file": "standard:ignored-file",
  "map-forbidden-import": "standard:forbidden-dependency",
  "map-missing-module": "standard:missing-module",
  "map-module-cycle": "standard:module-cycle",
  "map-spec-reaches-internal": "standard:forbidden-dependency",
  "map-test-reaches-internal": "standard:forbidden-dependency",
  "map-unmapped-config": "standard:unmapped-file",
  "map-unmapped-folder": "standard:unmapped-file",
  "oxlint-anti-slop-effect-no-manual-effect-error-tag": "oxlint:anti-slop-effect/no-manual-effect-error-tag",
  "oxlint-anti-slop-effect-no-manual-tag-comparison": "oxlint:anti-slop-effect/no-manual-tag-comparison",
  "oxlint-anti-slop-effect-no-manual-tagged-construction": "oxlint:anti-slop-effect/no-manual-tagged-construction",
  "oxlint-anti-slop-effect-no-service-constructor-imports": "oxlint:anti-slop-effect/no-service-constructor-imports",
  "oxlint-anti-slop-effect-prefer-effect-match": "oxlint:anti-slop-effect/prefer-effect-match",
  "oxlint-anti-slop-no-module-mocking": "oxlint:anti-slop/no-module-mocking",
  "oxlint-anti-slop-no-runtime-typeof": "oxlint:anti-slop/no-runtime-typeof",
  "oxlint-anti-slop-no-shape-in-symbol-names": "oxlint:anti-slop/no-shape-in-symbol-names",
  "oxlint-anti-slop-no-unknown-parameters": "oxlint:anti-slop/no-unknown-parameters",
  "oxlint-anti-slop-require-safety-comment-for-type-assertion": "oxlint:anti-slop/require-safety-comment-for-type-assertion",
  "oxlint-eslint-complexity": "oxlint:eslint/complexity",
  "oxlint-eslint-max-depth": "oxlint:eslint/max-depth",
  "oxlint-eslint-max-lines": "oxlint:eslint/max-lines",
  "oxlint-eslint-max-lines-per-function": "oxlint:eslint/max-lines-per-function",
  "oxlint-eslint-max-params": "oxlint:eslint/max-params",
  "oxlint-eslint-no-console": "oxlint:eslint/no-console",
  "oxlint-eslint-no-restricted-globals": "oxlint:eslint/no-restricted-globals",
  "oxlint-eslint-no-restricted-imports": "oxlint:eslint/no-restricted-imports",
  "oxlint-eslint-no-restricted-properties": "oxlint:eslint/no-restricted-properties",
  "oxlint-standard-no-export-all": "oxlint:standard/no-export-all",
  "oxlint-standard-no-root-reexport": "oxlint:standard/no-root-reexport",
  "pins-effect-version": "standard:effect-version",
  "pins-typescript-version": "standard:typescript-version",
  "pins-unpinned-dependency": "standard:unpinned-dependency",
  "suppression-ts-expect-error": "standard:inline-suppression",
  "tsconfig-drift": "standard:tsconfig-drift",
  "ts-type-error": "ts:type-error",
  "unsupported-file": "standard:unsupported-file",
  "untyped-file": "standard:untyped-file"
}

/** The fixtures whose rule is a warning: check reports it and exits 0. */
const WARNINGS: ReadonlySet<string> = new Set(["fallow-duplicate-export-alias"])

describe("check on fixture copies", () => {
  it.effect("clean → exit 0, no findings", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("clean"), ["--format", "json"])
      expect(run.stderr).toBe("")
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it("every violation fixture has an expected rule", () => {
    expect(readdirSync(`${fixturesDir}/violations`).sort()).toEqual(Object.keys(VIOLATIONS).sort())
  })

  for (const [fixture, rule] of Object.entries(VIOLATIONS)) {
    const code = WARNINGS.has(fixture) ? 0 : 1
    it.effect(`violations/${fixture} → exit ${code} with exactly ${rule}`, () =>
      Effect.gen(function*() {
        const run = yield* check(yield* copyFixture(`violations/${fixture}`), ["--format", "json"])
        expect(rulesOf(run)).toEqual([rule])
        expect(run.code).toBe(code)
      }).pipe(Effect.scoped, Effect.provide(realLayer)))
  }

  it.effect("human output gives §3's three lines per finding", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("violations/oxlint-eslint-no-console"))
      expect(run.code).toBe(1)
      expect(run.stdout).toMatch(
        /^src\/billing\/\S+:\d+:\d+ {2}error {2}oxlint:eslint\/no-console\n {2}.+\n {2}Fix: .+\n {2}See: node_modules\/@standard\/rules\/docs\/rules\/oxlint\/eslint\/no-console\.md \(ADR: node_modules\/@standard\/rules\/docs\/adr\/platform-boundary\.md\)\n\n1 error, 0 warnings\n$/
      )
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("output longer than a pipe's buffer, with exit 1 → all of it arrives through the pipe", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, "src/billing/noisy.ts", "console.log(\"noise\")\n".repeat(300))
      const run = yield* check(root, ["--format", "json"])
      expect(run.stdout.length).toBeGreaterThan(65_536)
      expect(findingsOf(run).filter((finding) => finding.rule === "eslint/no-console")).toHaveLength(300)
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("human output: warnings (R14)", () => {
  it.effect("by default a rule's warnings are one line with a count and the fix; --warnings lists each one", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/fallow-duplicate-export-alias")
      const summarised = yield* check(root)
      expect(summarised.stdout).toBe(
        [
          "Warnings, by rule (--warnings lists each one):",
          "  1 warning  fallow:duplicate-export-alias  Fix: Keep one name for the binding and remove the other export names, after moving their importers to the kept name.",
          "",
          "0 errors, 1 warning",
          ""
        ].join("\n")
      )
      expect(summarised.code).toBe(0)

      const listed = yield* check(root, ["--warnings"])
      expect(listed.stdout).toMatch(
        /^src\/billing\/index\.ts:14:10 {2}warning {2}fallow:duplicate-export-alias\n {2}One module exports .+\n {2}Fix: .+\n {2}See: node_modules\/@standard\/rules\/docs\/rules\/fallow\/duplicate-export-alias\.md .+\n\n0 errors, 1 warning\n$/u
      )
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("fix text", () => {
  it.effect("a fallow rule with a hand-written doc → the doc's fix, not fallow's action", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("violations/fallow-unused-export"), ["--format", "json"])
      expect(findingsOf(run).map((finding) => finding.fix)).toEqual([
        "Remove the export, or the whole declaration if nothing in its own file uses it either."
      ])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("unsupported-file's fix says to keep UI code out of the project, not out of a module", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("violations/unsupported-file"), ["--format", "json"])
      expect(findingsOf(run).map((finding) => finding.fix)).toEqual([
        expect.stringContaining("keep UI code out of the project check runs on (e.g. a separate package")
      ])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a fallow finding's See: is the doc the package ships, not fallow's site", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("violations/fallow-unused-export"))
      expect(run.stdout).toContain(
        "  See: node_modules/@standard/rules/docs/rules/fallow/unused-export.md (ADR: node_modules/@standard/rules/docs/adr/context-map.md)\n"
      )
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("no main, bin or exports → unused-file on live code, with the catalog's fix naming entry points", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const manifest = yield* read(`${root}/package.json`)
      yield* write(root, "package.json", manifest.replace(/\n\s*"main": "[^"]*",/u, ""))
      const run = yield* check(root, ["--format", "json"])
      const parsed: { readonly findings: ReadonlyArray<Finding & { readonly fix?: string }> } = JSON.parse(run.stdout)
      const unused = parsed.findings.filter((finding) => finding.rule === "unused-file")
      expect(unused.map((finding) => finding.file)).toContain("src/billing/index.ts")
      for (const finding of unused) {
        expect(finding.fix).toBe(
          "Delete this file if nothing loads it; otherwise declare it as an entry point (package.json main/bin/exports, or entries in standard.json)"
        )
      }
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("a committed ignore file can't take files out of the lint", () => {
  it.effect(".eslintignore naming the violating folder → the violation is still reported", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/oxlint-eslint-no-console")
      yield* write(root, ".eslintignore", "src/billing\n")
      yield* commitAll(root, "ignore billing")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toEqual(["oxlint:eslint/no-console"])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("baselines", () => {
  /** A third global-Error failure in legacy.ts: one more effect:globalErrorInEffectFailure warning. */
  const thirdFailure = `
export const settle = (amount: number): Effect.Effect<number, Error> =>
  amount > 0 ? Effect.succeed(amount) : Effect.fail(new Error("settle must be positive"))
`

  it.effect("the committed baseline covers its findings → exit 0", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("baseline"), ["--format", "json"])
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("save writes the baseline that covers this run's findings", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const root = yield* copyFixture("baseline")
      yield* fs.remove(`${root}/.standard/baseline.json`)
      expect(rulesOf(yield* check(root, ["--format", "json"]))).toEqual(["effect:globalErrorInEffectFailure"])

      const saved = yield* check(root, ["--save-baseline", "--format", "json"])
      expect(findingsOf(saved)).toEqual([])
      expect(saved.code).toBe(0)
      expect(saved.stderr).toContain("effect:globalErrorInEffectFailure: 2 findings in 1 file")
      expect(yield* read(`${root}/.standard/baseline.json`)).toBe(yield* read(`${fixturesDir}/baseline/.standard/baseline.json`))
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("save, then add a violation → exit 1 with only the new one", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      expect((yield* check(root, ["--save-baseline"])).code).toBe(0)
      yield* addLegacy(root, "audit", "\nexport const audit = (): void => {\n  console.log(\"audit\")\n}\n")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toEqual(["oxlint:eslint/no-console"])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a count above the baseline reports every finding of that (rule, file)", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      yield* addLegacy(root, "settle", thirdFailure)
      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run).map((finding) => `${finding.engine}:${finding.rule} ${finding.file}`)).toEqual(
        Array.from({ length: 3 }, () => "effect:globalErrorInEffectFailure src/billing/legacy.ts")
      )
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("raising a count in the saved baseline → baseline-growth against the base ref", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      yield* addLegacy(root, "settle", thirdFailure)
      const run = yield* check(root, ["--save-baseline", "--fail-on-baseline-growth", "--format", "json"])
      expect(findingsOf(run).map((finding) => `${finding.engine}:${finding.rule} ${finding.file}`)).toEqual([
        "standard:baseline-growth .standard/baseline.json"
      ])
      expect(run.code).toBe(1)

      // The growth check is on by default when CI is set, and off otherwise.
      expect((yield* check(root, [], { ci: true })).code).toBe(1)
      expect((yield* check(root)).code).toBe(0)
      expect((yield* check(root, ["--no-fail-on-baseline-growth"], { ci: true })).code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("baseline slack (R21)", () => {
  it.effect("one of two baselined findings fixed → a note after the summary, slack in json, the same exit code", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      const legacy = yield* read(`${root}/src/billing/legacy.ts`)
      yield* write(root, "src/billing/legacy.ts", legacy.replace(`Effect.fail(new Error("refund must be positive"))`, "Effect.succeed(-amount)"))
      yield* commitAll(root, "fix one of the baselined findings")
      const human = yield* check(root)
      expect(human.stdout.trimEnd().split("\n").at(-1)).toBe(
        "baseline allows 2 effect:globalErrorInEffectFailure in src/billing/legacy.ts, found 1 — run check --save-baseline to tighten it"
      )
      expect(human.code).toBe(0)
      const json = yield* check(root, ["--format", "json"])
      expect(JSON.parse(json.stdout).slack).toEqual([
        { rule: "effect:globalErrorInEffectFailure", file: "src/billing/legacy.ts", allowed: 2, found: 1 }
      ])
      // --affected sees only changed files, so it can't tell slack from a file it skipped.
      expect((yield* check(root, ["--affected"])).stdout).not.toContain("baseline allows")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

/** The oxlint findings of a run, as "rule file". */
const oxlintFindings = (run: Run): ReadonlyArray<string> =>
  findingsOf(run)
    .filter((finding) => finding.engine === "oxlint")
    .map((finding) => `${finding.rule} ${finding.file}`)
    .sort()

/**
 * Commits billing/helper.ts with double and triple, and billing/bulk.ts, the only user of triple; billing's entry
 * re-exports bulk and double.
 */
const addPricing = (root: string) =>
  Effect.gen(function*() {
    yield* write(root, "src/billing/helper.ts", [
      "/** Doubles a price. */",
      "export const double = (cents: number): number => cents * 2",
      "",
      "/** Triples a price. */",
      "export const triple = (cents: number): number => cents * 3",
      ""
    ].join("\n"))
    yield* write(root, "src/billing/bulk.ts", [
      "import { triple } from \"./helper.ts\"",
      "",
      "/** The price of three seats. */",
      "export const bulk = (cents: number): number => triple(cents)",
      ""
    ].join("\n"))
    yield* append(root, "src/billing/index.ts", "\nexport { bulk } from \"./bulk.ts\"\nexport { double } from \"./helper.ts\"\n")
    yield* commitAll(root, "helper and its users")
  })

/** The files of a run's fallow:unused-export findings. */
const unusedExportFiles = (run: Run): ReadonlyArray<string> =>
  findingsOf(run).filter((finding) => finding.rule === "unused-export").map((finding) => finding.file)

describe("--affected", () => {
  it.effect("an old max-lines violation on main and a new one on the branch → only the new one", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, "src/billing/old.ts", longModule("oldCodes"))
      yield* commitAll(root, "old violation on main")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      yield* write(root, "src/billing/new.ts", longModule("newCodes"))
      yield* commitAll(root, "new violation on the branch")

      const affected = yield* check(root, ["--affected", "--format", "json"])
      expect(oxlintFindings(affected)).toEqual(["eslint/max-lines src/billing/new.ts"])
      expect(affected.code).toBe(1)

      const full = yield* check(root, ["--format", "json"])
      expect(oxlintFindings(full)).toEqual(["eslint/max-lines src/billing/new.ts", "eslint/max-lines src/billing/old.ts"])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))


  it.effect("a committed file named like an oxlint flag is linted as a path, not obeyed", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      yield* append(root, "src/billing/index.ts", "console.log(\"leak\")\n")
      // fallow skips the planted file (git-ignored, force-added); oxlint must still see the real violation.
      yield* write(root, ".gitignore", `${yield* read(`${root}/.gitignore`)}--ignore-pattern=**.ts\n`)
      yield* write(root, "--ignore-pattern=**.ts", "")
      yield* git(root, ["add", "-f", "--", "--ignore-pattern=**.ts"])
      yield* commitAll(root, "a violation and a flag-named file")

      const run = yield* check(root, ["--affected", "--format", "json"])
      expect(oxlintFindings(run)).toContain("eslint/no-console src/billing/index.ts")
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("no change since main → nothing to lint, exit 0", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("clean"), ["--affected", "--format", "json"])
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

/** The files of a run's standard:forbidden-dependency findings. */
const forbiddenFiles = (run: Run): ReadonlyArray<string> =>
  findingsOf(run).filter((finding) => finding.rule === "forbidden-dependency").map((finding) => finding.file)

describe("--affected: changes that reach files they didn't touch", () => {
  it.effect("a changed export that breaks an unedited file → still reported", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      const fs = yield* FileSystem.FileSystem
      const platform = yield* fs.readFileString(`${root}/src/platform/index.ts`)
      yield* fs.writeFileString(`${root}/src/platform/index.ts`, platform.replace("export const logLine", "export const writeLine"))
      yield* commitAll(root, "rename an export")

      const run = yield* check(root, ["--affected", "--format", "json"])
      expect(findingsOf(run).filter((finding) => finding.engine === "ts").map((finding) => finding.file)).toContain(
        "src/billing/index.ts"
      )
      expect(run.code).toBe(1)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("deleting the last user of an export → its unused-export is reported, as in a full run", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* addPricing(root)
      expect((yield* check(root, ["--format", "json"])).code).toBe(0)

      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      yield* git(root, ["rm", "--quiet", "src/billing/bulk.ts"])
      const entry = yield* read(`${root}/src/billing/index.ts`)
      yield* write(root, "src/billing/index.ts", entry.replace("export { bulk } from \"./bulk.ts\"\n", ""))
      yield* commitAll(root, "drop bulk pricing")

      expect(unusedExportFiles(yield* check(root, ["--format", "json"]))).toEqual(["src/billing/helper.ts"])
      const affected = yield* check(root, ["--affected", "--format", "json"])
      expect(unusedExportFiles(affected)).toEqual(["src/billing/helper.ts"])
      expect(affected.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a standard.json edit that forbids an existing import → reported, as in a full run", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      const map = yield* read(`${root}/standard.json`)
      yield* write(root, "standard.json", map.replace('"mayUse": ["platform"]', '"mayUse": []'))
      yield* commitAll(root, "narrow billing's map")

      const affected = yield* check(root, ["--affected", "--format", "json"])
      expect(rulesOf(affected)).toContain("standard:forbidden-dependency")
      expect(affected.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a tsconfig.json paths edit that sends an import to a forbidden module → reported, as in a full run", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const map = yield* read(`${root}/standard.json`)
      yield* write(root, "standard.json", map.replace(
        `"platform": { "path": "src/platform", "mayUse": [] }`,
        `"platform": { "path": "src/platform", "mayUse": [] },\n    "ledger": { "path": "src/ledger", "mayUse": ["platform"] }`
      ))
      yield* write(root, "src/ledger/index.ts", `export { logLine, readEnv } from "../platform/index.ts"\n`)
      const config = yield* read(`${root}/tsconfig.json`)
      yield* write(root, "tsconfig.json", config.replace(`"noEmit": true,`, `"noEmit": true, "paths": { "@app/io": ["./src/platform/index.ts"] },`))
      const entry = yield* read(`${root}/src/billing/index.ts`)
      yield* write(root, "src/billing/index.ts", entry.replace(`"../platform/index.ts"`, `"@app/io"`))
      yield* commitAll(root, "billing reaches platform through a paths alias")

      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      const aliased = yield* read(`${root}/tsconfig.json`)
      yield* write(root, "tsconfig.json", aliased.replace(`"./src/platform/index.ts"`, `"./src/ledger/index.ts"`))
      yield* commitAll(root, "point the alias at ledger")

      expect(forbiddenFiles(yield* check(root, ["--format", "json"]))).toEqual(["src/billing/index.ts"])
      const affected = yield* check(root, ["--affected", "--format", "json"])
      expect(forbiddenFiles(affected)).toEqual(["src/billing/index.ts"])
      expect(affected.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
