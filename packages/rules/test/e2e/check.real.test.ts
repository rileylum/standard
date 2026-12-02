import { readdirSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Path } from "effect"
import { Process } from "../../src/platform/index.ts"
import { copyFixture, fixturesDir, packageDir, realLayer } from "../support/index.ts"

/**
 * The check binary, end to end: built from this package, run as a consumer runs it (through
 * node_modules/@standard/rules) on fixture copies in temp git repos.
 */

interface Finding {
  readonly engine: string
  readonly rule: string
  readonly file: string
  readonly severity: string
}

interface Run {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

const BIN = "node_modules/@standard/rules/dist/main.js"

const build = Effect.gen(function*() {
  const proc = yield* Process
  const result = yield* proc.runBin({ pkg: "typescript", bin: "tsc" }, ["-p", "tsconfig.build.json"], packageDir)
  if (result.code !== 0) {
    return yield* Effect.die(new Error(`build failed: ${result.stdout}${result.stderr}`))
  }
}).pipe(Effect.orDie, Effect.provide(realLayer))

const built = Effect.runSync(Effect.cached(build))

/**
 * Runs check in root with CI unset (or set, with ci), so the growth default doesn't follow the test runner's
 * environment.
 */
const check = (root: string, args: ReadonlyArray<string> = [], options: { readonly ci?: boolean; readonly bin?: string } = {}) =>
  Effect.gen(function*() {
    yield* built
    const proc = yield* Process
    const env = options.ci === true ? ["CI=true"] : ["-u", "CI"]
    const run: Run = yield* proc.run("env", [...env, process.execPath, options.bin ?? BIN, ...args], root)
    return run
  }).pipe(Effect.orDie)

const findingsOf = (run: Run): ReadonlyArray<Finding> => {
  const parsed: { readonly findings: ReadonlyArray<Finding> } = JSON.parse(run.stdout)
  return parsed.findings
}

const rulesOf = (run: Run): ReadonlyArray<string> =>
  [...new Set(findingsOf(run).map((finding) => `${finding.engine}:${finding.rule}`))].sort()

const git = (root: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const proc = yield* Process
    const result = yield* proc.run("git", [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args
    ], root)
    if (result.code !== 0) {
      return yield* Effect.die(new Error(`git ${args.join(" ")}: ${result.stderr}`))
    }
    return result.stdout
  }).pipe(Effect.orDie)

const commitAll = (root: string, message: string) =>
  git(root, ["add", "-A"]).pipe(Effect.andThen(git(root, ["commit", "--quiet", "-m", message])))

const write = (root: string, file: string, content: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
    yield* fs.writeFileString(path.join(root, file), content)
  }).pipe(Effect.orDie)

const append = (root: string, file: string, content: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const before = yield* fs.readFileString(path.join(root, file))
    yield* fs.writeFileString(path.join(root, file), `${before}${content}`)
  }).pipe(Effect.orDie)

/** Adds an exported function to the baseline fixture's legacy.ts and re-exports it from billing's entry, so it's used. */
const addLegacy = (root: string, name: string, code: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const entry = `${root}/src/billing/index.ts`
    yield* append(root, "src/billing/legacy.ts", code)
    const text = yield* fs.readFileString(entry)
    yield* fs.writeFileString(entry, text.replace("export { charge, refund }", `export { charge, refund, ${name} }`))
  }).pipe(Effect.orDie)

const read = (file: string) => FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(Effect.orDie)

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
  "fallow-high-cognitive-complexity": "fallow:high-cognitive-complexity",
  "fallow-unused-export": "fallow:unused-export",
  "map-forbidden-import": "standard:forbidden-dependency",
  "map-missing-module": "standard:missing-module",
  "map-module-cycle": "standard:module-cycle",
  "map-test-reaches-internal": "standard:forbidden-dependency",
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
  "ts-type-error": "ts:type-error",
  "unsupported-file": "standard:unsupported-file"
}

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
    it.effect(`violations/${fixture} → exit 1 with exactly ${rule}`, () =>
      Effect.gen(function*() {
        const run = yield* check(yield* copyFixture(`violations/${fixture}`), ["--format", "json"])
        expect(rulesOf(run)).toEqual([rule])
        expect(run.code).toBe(1)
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
})

describe("fix text", () => {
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

describe("check stops with exit 2 when it can't give a verdict", () => {
  it.effect("a removed rule doc → exit 2 naming the rule", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      yield* built
      const pkg = yield* fs.makeTempDirectoryScoped({ prefix: "standard-package-" })
      for (const dir of ["dist", "docs"]) {
        yield* fs.copy(`${packageDir}/${dir}`, `${pkg}/${dir}`)
      }
      yield* fs.copyFile(`${packageDir}/package.json`, `${pkg}/package.json`)
      for (const link of ["node_modules", "oxlint", "fallow", "tsconfig", "schema"]) {
        yield* fs.symlink(`${packageDir}/${link}`, `${pkg}/${link}`)
      }
      yield* fs.remove(`${pkg}/docs/rules/ts/type-error.md`)

      const run = yield* check(yield* copyFixture("violations/ts-type-error"), [], { bin: `${pkg}/dist/main.js` })
      expect(run.stderr).toContain("ts:type-error")
      expect(run.stdout).toBe("")
      expect(run.code).toBe(2)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("--affected --save-baseline → exit 2, and no baseline is written", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const run = yield* check(root, ["--affected", "--save-baseline"])
      expect(run.stderr).toContain("--affected")
      expect(run.code).toBe(2)
      expect(yield* FileSystem.FileSystem.use((fs) => fs.exists(`${root}/.standard/baseline.json`))).toBe(false)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("an invalid standard.json → exit 2", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, "standard.json", `{ "modules": { "billing": { "path": "src/billing", "mayUse": ["ledger"] } } }\n`)
      const run = yield* check(root)
      expect(run.stderr).toContain("standard.json is invalid")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("an unknown flag → exit 2", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("clean"), ["--no-such-flag"])
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("check stops with exit 2 and says how to fix it", () => {
  it.effect("a committed symlink at .standard/fallow.json → exit 2, and the file it points at is untouched", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const fs = yield* FileSystem.FileSystem
      const outside = yield* fs.makeTempDirectoryScoped()
      yield* fs.writeFileString(`${outside}/important.txt`, "precious")
      yield* fs.makeDirectory(`${root}/.standard`)
      yield* fs.symlink(`${outside}/important.txt`, `${root}/.standard/fallow.json`)
      yield* commitAll(root, "a symlinked generated config")

      const run = yield* check(root)
      expect(run.stderr).toContain("symbolic link")
      expect(run.code).toBe(2)
      expect(yield* read(`${outside}/important.txt`)).toBe("precious")
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("no standard.json → exit 2, saying to create it or pass --root", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["rm", "--quiet", "standard.json"])
      const run = yield* check(root)
      expect(run.stderr).toContain("No standard.json in")
      expect(run.stderr).toContain("--root")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a malformed module path → exit 2 with the readable rule, not the RegExp", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const map = yield* read(`${root}/standard.json`)
      yield* write(root, "standard.json", map.replace('"src/billing"', '"src/billing/"'))
      const run = yield* check(root)
      expect(run.stderr).toContain("modules.billing.path: A module path is a folder")
      expect(run.stderr).not.toContain("RegExp")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("CI in a shallow clone without the base branch → exit 2 with the ways to fix it", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      const fs = yield* FileSystem.FileSystem
      const shallow = `${yield* fs.makeTempDirectoryScoped()}/shallow`
      yield* git(root, ["clone", "--quiet", "--depth", "1", "--branch", "feature", `file://${root}`, shallow])
      yield* fs.symlink(`${root}/node_modules`, `${shallow}/node_modules`)

      const run = yield* check(shallow, [], { ci: true })
      expect(run.stderr).toContain("merge-base of HEAD and main")
      expect(run.stderr).toContain("fetch-depth: 0")
      expect(run.stderr).toContain("--no-fail-on-baseline-growth")
      expect(run.code).toBe(2)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("--affected in a shallow clone without the base branch → exit 2 with the ways to fix it", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      const fs = yield* FileSystem.FileSystem
      const shallow = `${yield* fs.makeTempDirectoryScoped()}/shallow`
      yield* git(root, ["clone", "--quiet", "--depth", "1", "--branch", "feature", `file://${root}`, shallow])
      yield* fs.symlink(`${root}/node_modules`, `${shallow}/node_modules`)

      const run = yield* check(shallow, ["--affected"], { ci: true })
      expect(run.stderr).toContain("--affected compares with the merge-base of HEAD and main")
      expect(run.stderr).toContain("fetch-depth: 0")
      expect(run.code).toBe(2)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("outside a git repository → exit 2, saying how to start one", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* FileSystem.FileSystem.use((fs) => fs.remove(`${root}/.git`, { recursive: true }))
      const run = yield* check(root)
      expect(run.stderr).toContain("check needs a git repository")
      expect(run.stderr).toContain("git init")
      expect(run.code).toBe(2)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("no package.json → exit 2, saying to create it or pass --root", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["rm", "--quiet", "package.json"])
      const run = yield* check(root)
      expect(run.stderr).toContain("No package.json in")
      expect(run.stdout).toBe("")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a package.json that isn't JSON → exit 2, saying to fix its syntax", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, "package.json", `${yield* read(`${root}/package.json`)},\n`)
      const run = yield* check(root)
      expect(run.stderr).toContain("package.json is not valid JSON")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("CI --save-baseline in a shallow clone → exit 2, and no baseline is written", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/oxlint-eslint-no-console")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      const fs = yield* FileSystem.FileSystem
      const shallow = `${yield* fs.makeTempDirectoryScoped()}/shallow`
      yield* git(root, ["clone", "--quiet", "--depth", "1", "--branch", "feature", `file://${root}`, shallow])
      yield* fs.symlink(`${root}/node_modules`, `${shallow}/node_modules`)

      const run = yield* check(shallow, ["--save-baseline"], { ci: true })
      expect(run.stderr).toContain("merge-base of HEAD and main")
      expect(run.code).toBe(2)
      expect(yield* fs.exists(`${shallow}/.standard/baseline.json`)).toBe(false)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("--save-baseline --rule with an id no rule has → exit 2, and no baseline is written", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/oxlint-eslint-no-console")
      const run = yield* check(root, ["--save-baseline", "--rule", "oxlint:nosuch/rule"])
      expect(run.stderr).toContain("no rule has that id")
      expect(run.code).toBe(2)
      expect(yield* FileSystem.FileSystem.use((fs) => fs.exists(`${root}/.standard/baseline.json`))).toBe(false)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))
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

/** The oxlint findings of a run, as "rule file". */
const oxlintFindings = (run: Run): ReadonlyArray<string> =>
  findingsOf(run)
    .filter((finding) => finding.engine === "oxlint")
    .map((finding) => `${finding.rule} ${finding.file}`)
    .sort()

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
