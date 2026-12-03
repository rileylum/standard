import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import {
  built,
  check,
  commitAll,
  copyFixture,
  findingsOf,
  git,
  packageDir,
  read,
  realLayer,
  rulesOf,
  write
} from "../support/index.ts"

/**
 * The check binary, end to end, where check stops (exit 2) instead of giving a verdict, and where the project's own
 * config would switch a gate off or make tsc write outside the project.
 */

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

  it.effect("no TypeScript installed in the project → exit 2, saying to install the pinned version", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* FileSystem.FileSystem.use((fs) => fs.remove(`${root}/node_modules/typescript`))
      // The test runner's NODE_PATH (set by pnpm's bin shim) would lead effect-tsgo to this repo's TypeScript.
      const run = yield* check(root, [], { unset: ["NODE_PATH"] })
      expect(run.stderr).toContain("effect-tsgo can't find TypeScript in this project")
      expect(run.stderr).toContain("pnpm add -D --save-exact typescript@7.0.2")
      expect(run.code).toBe(2)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("an unknown flag → exit 2", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("clean"), ["--no-such-flag"])
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("check stops with exit 2 and says how to fix it: the project's files", () => {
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

  it.effect("a solution-style tsconfig.json → exit 2, saying it isn't supported", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/ts-type-error")
      const config = yield* read(`${root}/tsconfig.json`)
      yield* write(root, "tsconfig.app.json", config.replace(`"noEmit": true,`, `"noEmit": true, "composite": true,`))
      yield* write(root, "tsconfig.json", `{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }\n`)
      yield* commitAll(root, "a solution-style tsconfig")

      const run = yield* check(root)
      expect(run.stderr).toContain("solution-style configs with references aren't supported in this version")
      expect(run.stdout).toBe("")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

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
})

describe("check stops with exit 2 and says how to fix it: tsconfig.json", () => {
  it.effect("no tsconfig.json → exit 2, saying to create one that extends the standard's base", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["rm", "--quiet", "tsconfig.json"])
      const run = yield* check(root)
      expect(run.stderr).toContain("No tsconfig.json in")
      expect(run.stderr).toContain("@standard/rules/tsconfig/base.json")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("an unknown option or a syntax error in tsconfig.json → exit 2 with tsc's error, not a bug report", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const config = yield* read(`${root}/tsconfig.json`)
      yield* write(root, "tsconfig.json", config.replace(`"noEmit": true,`, `"noEmit": true, "bogusOpt": true,`))
      const unknown = yield* check(root)
      expect(unknown.stderr).toContain("error TS5023: Unknown compiler option 'bogusOpt'.")
      expect(unknown.stderr).not.toContain("bug in @standard/rules")
      expect(unknown.code).toBe(2)

      yield* write(root, "tsconfig.json", config.replace(`"noEmit": true,`, `"noEmit": true`))
      const syntax = yield* check(root)
      expect(syntax.stderr).toMatch(/tsconfig\.json\(\d+,\d+\): error TS1005/u)
      expect(syntax.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("check stops with exit 2 and says how to fix it: standard.json", () => {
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

  it.effect("four mistakes in standard.json → exit 2 listing all four, each with its fix", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, "standard.json", JSON.stringify({
        modules: {
          billing: { path: "src/billing/", mayUse: ["platform", 3], uses: [] },
          platform: { mayUse: [] }
        }
      }))
      const run = yield* check(root)
      const bullets = run.stderr.split("\n").filter((line) => line.startsWith("  - "))
      expect(bullets).toHaveLength(4)
      expect(run.stderr).toContain("modules.billing.uses is not a field standard.json knows")
      expect(run.stderr).toContain("modules.billing.path: A module path is a folder")
      expect(run.stderr).toContain("modules.billing.mayUse[1] has the wrong type (expected string)")
      expect(run.stderr).toContain("modules.platform.path is missing")
      expect(run.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("an entry that is a glob, or names no file → exit 2, saying to list each existing file (R12)", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const map = yield* read(`${root}/standard.json`)
      const withEntry = (entry: string) =>
        map.replace('"mayUse": ["platform"]', `"mayUse": ["platform"], "entries": ["${entry}"]`)

      yield* write(root, "standard.json", withEntry("src/billing/*.ts"))
      const glob = yield* check(root)
      expect(glob.stderr).toContain("modules.billing.entries[0]: An entry is one file")
      expect(glob.code).toBe(2)

      yield* write(root, "standard.json", withEntry("src/billing/gen.ts"))
      const absent = yield* check(root)
      expect(absent.stderr).toContain("modules.billing.entries has src/billing/gen.ts, which is not a file in the project")
      expect(absent.stdout).toBe("")
      expect(absent.code).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("check stops with exit 2 and says how to fix it: shallow clones and --save-baseline", () => {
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

  it.effect("a full clone on a branch, with origin/main but no local main → CI and --affected measure from origin/main", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      const fs = yield* FileSystem.FileSystem
      const clone = `${yield* fs.makeTempDirectoryScoped()}/clone`
      yield* git(root, ["clone", "--quiet", "--branch", "feature", `file://${root}`, clone])
      yield* fs.symlink(`${root}/node_modules`, `${clone}/node_modules`)
      expect(yield* git(clone, ["branch", "--list", "main"])).toBe("")

      const growth = yield* check(clone, [], { ci: true })
      expect(growth.stderr).toBe("")
      expect(growth.code).toBe(0)
      const affected = yield* check(clone, ["--affected"], { ci: true })
      expect(affected.stderr).toBe("")
      expect(affected.code).toBe(0)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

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

describe("the project's tsconfig.json can't switch the gates off", () => {
  it.effect("turning floatingEffect off in the Effect plugin entry → tsconfig-drift, so check still fails", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/effect-floatingEffect")
      const config = yield* read(`${root}/tsconfig.json`)
      yield* write(root, "tsconfig.json", config.replace(
        `"noEmit": true,`,
        `"noEmit": true, "plugins": [{ "name": "@effect/language-service", "diagnosticSeverity": { "floatingEffect": "off" } }],`
      ))
      yield* commitAll(root, "turn floatingEffect off")

      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).not.toContain("effect:floatingEffect")
      expect(rulesOf(run)).toContain("standard:tsconfig-drift")
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("noCheck can't switch the type check off", () => {
  it.effect("noCheck: true on a type error → the type error is still reported, with tsconfig-drift", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/ts-type-error")
      const config = yield* read(`${root}/tsconfig.json`)
      yield* write(root, "tsconfig.json", config.replace(`"noEmit": true,`, `"noEmit": true, "noCheck": true,`))
      yield* commitAll(root, "skip the type check")

      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toEqual(["standard:tsconfig-drift", "ts:type-error"])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("tsc writes nothing outside check's own folders", () => {
  it.effect("a tsconfig pointing tsBuildInfoFile and generateTrace outside the project → drift, and the files are untouched", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const root = yield* copyFixture("clean")
      const outside = yield* fs.makeTempDirectoryScoped()
      yield* fs.writeFileString(`${outside}/victim.txt`, "precious")
      const config = yield* read(`${root}/tsconfig.json`)
      yield* write(root, "tsconfig.json", config.replace(
        `"noEmit": true,`,
        `"noEmit": true, "composite": true, "tsBuildInfoFile": "${outside}/victim.txt", "generateTrace": "${outside}/trace",`
      ))
      yield* commitAll(root, "a tsconfig that writes outside the project")

      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run).map((finding) => `${finding.engine}:${finding.rule}`)).toEqual(["standard:tsconfig-drift"])
      expect(run.code).toBe(1)
      expect(yield* read(`${outside}/victim.txt`)).toBe("precious")
      expect(yield* fs.exists(`${outside}/trace`)).toBe(false)
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))
})
