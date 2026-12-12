import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Ref } from "effect"
import { BASELINE_FILE, BaselineInvalid, encode } from "../baseline/index.ts"
import { MissingCatalogEntry } from "../catalog/index.ts"
import { EngineFailed, exitCode, TsconfigInvalid, TsconfigMissing, Unsupported } from "../findings/index.ts"
import type { EngineContext, Finding } from "../findings/index.ts"
import { MapInvalid, MapMissing } from "../map/index.ts"
import { NotAGitRepo } from "../affected/index.ts"
import { PackageJsonMissing } from "../pins/index.ts"
import { AffectedBaseMissing, describeFailure, GrowthBaseMissing, pipeline, run } from "./index.ts"
import { ADR, deps, doc, DOCS, fakeEngine, finding, options, platform, ROOT, tsconfigReport, withEngine } from "./testing/index.ts"

describe("pipeline: stages", () => {
  it.effect("enriches every finding from the catalog and sorts by file, then line", () =>
    withEngine([finding("error", "src/b.ts", 2), finding("warning", "src/a.ts", 9), finding("error", "src/b.ts", 1)], (d, calls) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings.map((f) => `${f.file}:${f.line ?? 0} ${f.rule}`)).toEqual([
          "src/a.ts:9 warning",
          "src/b.ts:1 error",
          "src/b.ts:2 error"
        ])
        expect(outcome.findings[0]).toMatchObject({
          fix: "Fix fake:warning.",
          doc: "node_modules/@standard/rules/docs/rules/fake/warning.md",
          adr: "node_modules/@standard/rules/docs/adr/testing.md"
        })
        expect(yield* Ref.get(calls)).toEqual([{ root: ROOT }])
        expect(Option.isNone(outcome.saved)).toBe(true)
      })).pipe(Effect.provide(platform())))

  it.effect("--affected narrows the engines to the changed files and the merge-base, and names deleted files and the tsconfig chain", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        yield* pipeline(options({ affected: true }), d)
        expect(yield* Ref.get(calls)).toEqual([
          {
            root: ROOT,
            files: ["src/app/index.ts"],
            deleted: [],
            baseRef: "base-sha",
            configs: ["tsconfig.json", "tsconfig.base.json"]
          }
        ])
      })).pipe(Effect.provide(platform())))

  it.effect("a module file tsc's own file list leaves out → standard:untyped-file (R17)", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<EngineContext>>([])
      const outcome = yield* pipeline(options(), deps(fakeEngine(calls, []), { ...tsconfigReport, files: Option.some([]) }))
      expect(outcome.findings.map((f) => `${f.file} ${f.engine}:${f.rule}`)).toEqual(["src/app/index.ts standard:untyped-file"])
    }).pipe(Effect.provide(platform({ files: { [`${DOCS}/rules/standard/untyped-file.md`]: doc("standard:untyped-file") } }))))

  it.effect("when tsc can't show the config, no file is untyped: the tsc engine reports why", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<EngineContext>>([])
      const outcome = yield* pipeline(options(), deps(fakeEngine(calls, []), { ...tsconfigReport, files: Option.none() }))
      expect(outcome.findings).toEqual([])
    }).pipe(Effect.provide(platform())))

  it.effect("a module with no folder → standard:missing-module", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings.map((f) => `${f.engine}:${f.rule}`)).toEqual(["standard:missing-module"])
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/standard.json`]:
              `{ "modules": { "app": { "path": "src/app", "mayUse": [] }, "gone": { "path": "src/gone", "mayUse": [] } } }\n`
          }
        }))
      ))

})

/** The package roots the engines get for a pnpm-workspace.yaml, with apps/a holding a package.json. */
const rootsFor = (yaml: string) =>
  withEngine([], (d, calls) =>
    Effect.gen(function*() {
      const outcome = yield* pipeline(options(), d)
      expect(outcome.findings).toEqual([])
      return (yield* Ref.get(calls)).map((ctx) => ctx.packageRoots)
    })).pipe(Effect.provide(platform({
      untracked: ["apps/a/package.json"],
      files: { [`${ROOT}/apps/a/package.json`]: "{}\n", [`${ROOT}/pnpm-workspace.yaml`]: yaml }
    })))

describe("pipeline: package roots", () => {
  it.effect("packages: as a flow list over several lines gives the same package roots as the block list", () =>
    Effect.gen(function*() {
      const block = yield* rootsFor("packages:\n  - apps/*\n")
      expect(block).toEqual([["apps/a"]])
      expect(yield* rootsFor("packages: [\n  apps/*\n]\n")).toEqual(block)
    }))
})

const SUPPRESSION = "oxlint-" + "disable"

/** A project with a linked worktree at wt: git lists its files as untracked, and Git.worktrees names it. */
const withWorktree = (more: { readonly files?: Record<string, string>; readonly untracked?: ReadonlyArray<string> } = {}) =>
  platform({
    worktrees: ["wt"],
    untracked: ["wt/apps/a/src/x.ts", "wt/stray.ts", "wt/apps/b/package.json", ...(more.untracked ?? [])],
    files: {
      [`${ROOT}/wt/apps/a/src/x.ts`]: `// ${SUPPRESSION}\nexport const x = 1\n`,
      [`${ROOT}/wt/stray.ts`]: "export const stray = 1\n",
      [`${ROOT}/wt/apps/b/package.json`]: "{}\n",
      [`${DOCS}/rules/standard/inline-suppression.md`]: doc("standard:inline-suppression"),
      [`${DOCS}/rules/standard/unsupported-file.md`]: doc("standard:unsupported-file"),
      ...more.files
    }
  })

describe("pipeline: worktrees under the root", () => {
  it.effect("the engines get the worktrees' folders, and no check that reads git's file list sees a file in one", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(yield* Ref.get(calls)).toEqual([{ root: ROOT, worktrees: ["wt"] }])
        expect(outcome.findings).toEqual([])
      })).pipe(Effect.provide(withWorktree({
        files: { [`${ROOT}/pnpm-workspace.yaml`]: "packages:\n  - \"wt/apps/*\"\n" }
      }))))

  it.effect("the same suppression in a file of the project is still found", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings.map((f) => `${f.file} ${f.engine}:${f.rule}`)).toEqual([
          "apps/a/src/x.ts standard:inline-suppression"
        ])
      })).pipe(Effect.provide(withWorktree({
        untracked: ["apps/a/src/x.ts"],
        files: { [`${ROOT}/apps/a/src/x.ts`]: `// ${SUPPRESSION}\nexport const x = 1\n` }
      }))))

  it.effect("a module whose only files are in a worktree is missing; an entry only a worktree holds stops the run", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings.map((f) => `${f.engine}:${f.rule}`)).toEqual(["standard:missing-module"])
        const entry = yield* Effect.flip(pipeline(options(), d).pipe(Effect.provide(withWorktree({
          files: {
            [`${ROOT}/standard.json`]:
              `{ "modules": { "app": { "path": "src/app", "mayUse": [], "entries": ["wt/stray.ts"] } } }\n`
          }
        }))))
        expect(entry).toBeInstanceOf(MapInvalid)
      })).pipe(Effect.provide(withWorktree({
        files: {
          [`${ROOT}/standard.json`]:
            `{ "modules": { "app": { "path": "src/app", "mayUse": [] }, "wta": { "path": "wt/apps/a/src", "mayUse": [] } } }\n`
        }
      }))))

  it.effect("--affected leaves a changed or deleted file in a worktree out of the engines' files and deleted", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        yield* pipeline(options({ affected: true }), d)
        expect(yield* Ref.get(calls)).toEqual([
          {
            root: ROOT,
            files: ["src/app/index.ts"],
            deleted: ["src/gone.ts"],
            baseRef: "base-sha",
            configs: ["tsconfig.json", "tsconfig.base.json"],
            worktrees: ["wt"]
          }
        ])
      })).pipe(Effect.provide(platform({
        worktrees: ["wt"],
        changed: ["src/app/index.ts", "wt/x.ts"],
        deleted: ["src/gone.ts", "wt/y.ts"]
      }))))

  it.effect("a folder registered as a worktree that holds a tracked path stops the run before any engine (review 1, R1)", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options(), d))
        expect(error).toBeInstanceOf(Unsupported)
        expect(error).toMatchObject({
          message: expect.stringContaining(
            "src/app/ is registered as a linked git worktree, but the project tracks src/app/index.ts in it"
          )
        })
        expect(String(error.message)).not.toContain("wt/")
        expect(yield* Ref.get(calls)).toEqual([])
      })).pipe(Effect.provide(platform({ worktrees: ["src/app", "wt"] }))))
})

describe("pipeline: what stops it before any engine runs", () => {
  it.effect("an entry that names no file in the project → MapInvalid, before any engine runs (R12)", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options(), d))
        expect(error).toBeInstanceOf(MapInvalid)
        expect(error).toMatchObject({
          problems: [
            "modules.app.entries has src/app/gen.ts, which is not a file in the project. An entry names one file that exists; fix the path or remove the entry."
          ]
        })
        expect(yield* Ref.get(calls)).toEqual([])
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/standard.json`]:
              `{ "modules": { "app": { "path": "src/app", "mayUse": [], "entries": ["src/app/index.ts", "src/app/gen.ts"] } } }\n`
          }
        }))
      ))

  it.effect("no package.json at the root → PackageJsonMissing", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options(), d))
        expect(error._tag).toBe("PackageJsonMissing")
        expect(yield* Ref.get(calls)).toEqual([])
      })).pipe(Effect.provide(platform({ omit: [`${ROOT}/package.json`] }))))

  it.effect("--affected with no merge-base → AffectedBaseMissing", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options({ affected: true }), d))
        expect(error._tag).toBe("AffectedBaseMissing")
        expect(yield* Ref.get(calls)).toEqual([])
      })).pipe(Effect.provide(platform({ noMergeBase: true }))))
})

const DECLARED = `{ "devDependencies": { "@standard/rules": "0.1.0" } }\n`
const OVERRIDDEN = `overrides:\n  "@standard/rules": 0.3.7\n`

const BASELINE = encode({
  version: 1,
  counts: { "fake:warning": { "src/a.ts": 1 } },
  adrs: { "fake:warning": ADR }
})

/**
 * What the growth check finds when the baseline holds a count for a rule new in 0.2.0, with 0.3.8 installed, given the
 * base's pnpm-workspace.yaml, package.json and baseline (by default none, so the count is growth unless the rule is new).
 */
const growthOver = (yaml: string, packageJson = DECLARED, atBase: Record<string, string> = {}) =>
  withEngine([finding("warning", "src/a.ts", 1)], (d) =>
    pipeline(options({ failOnBaselineGrowth: true }), { ...d, version: "0.3.8" })).pipe(
      Effect.map(({ findings }) => findings),
      Effect.provide(platform({
        files: {
          [`${DOCS}/rules/fake/warning.md`]: doc("fake:warning").replace("since: 0.1.0", "since: 0.2.0"),
          [`${ROOT}/${ADR}`]: "# why\n",
          [`${ROOT}/${BASELINE_FILE}`]: BASELINE
        },
        atBase: { "package.json": packageJson, "pnpm-workspace.yaml": yaml, ...atBase }
      }))
    )

const GROWTH = expect.objectContaining({ rule: "baseline-growth", severity: "error" })

/** A base file pnpm reads and check doesn't: the comment has no space before its #. */
const UNREADABLE = `packages: [apps/*]# note\n${OVERRIDDEN}`

/** The warning when it can't be read: no rule counts as new, and the fix gives the base's line and the reason. */
const NONE_NEW = {
  engine: "standard",
  rule: "baseline-growth",
  file: BASELINE_FILE,
  severity: "warning",
  message: "baseline growth checked with no rule counted as new: the base's pnpm-workspace.yaml can't be read",
  fix: "If this change upgrades the standard and a rule the upgrade adds is reported as growth, first repair the base's " +
    "pnpm-workspace.yaml in its own PR (line 1: Comments must be separated from other tokens by white space characters), " +
    "then bring this change up to date with it.",
  doc: "node_modules/@standard/rules/docs/rules/standard/baseline-growth.md",
  adr: "node_modules/@standard/rules/docs/adr/testing.md"
}

describe("pipeline: baseline growth when the base's pnpm-workspace.yaml can't be read", () => {
  it.effect("growth is an error, even for a rule newer than the version the base declares, and a warning says why", () =>
    Effect.gen(function*() {
      const found = yield* growthOver(UNREADABLE)
      expect(found).toEqual([GROWTH, NONE_NEW])
      expect(exitCode(found)).toBe(1)
      // Read, the same base without its override is on 0.1.0, so the rule is new.
      expect(yield* growthOver("packages: [apps/*] # note\n")).toEqual([])
    }))

  it.effect("with no growth, only the warning, which fails nothing", () =>
    Effect.gen(function*() {
      const found = yield* growthOver(UNREADABLE, DECLARED, { [BASELINE_FILE]: BASELINE })
      expect(found).toEqual([NONE_NEW])
      expect(exitCode(found)).toBe(0)
    }))

  it.effect("growth is checked as usual, with no warning, when the base's version is known all the same", () =>
    Effect.gen(function*() {
      expect(yield* growthOver(`packages: [apps/*] # note\n${OVERRIDDEN}`)).toEqual([GROWTH])
      // Its packages: can't be read, or one of its overrides, but the standard's can.
      expect(yield* growthOver(`# the apps\npackages: apps/*\n${OVERRIDDEN}`)).toEqual([GROWTH])
      expect(yield* growthOver("packages: apps/*\n")).toEqual([])
      expect(yield* growthOver(`${OVERRIDDEN}  left-pad: 1\n`)).toEqual([GROWTH])
      // The standard's own package gives its own version; a base with no standard has none of its rules yet.
      expect(yield* growthOver(UNREADABLE, `{ "name": "@standard/rules", "version": "0.3.7" }\n`)).toEqual([GROWTH])
      expect(yield* growthOver(UNREADABLE, `{ "name": "app" }\n`)).toEqual([])
    }))
})

/** A base whose overrides of the standard both apply, with different values. */
const AMBIGUOUS =
  `{ "devDependencies": { "@standard/rules": "0.1.0" }, "pnpm": { "overrides": { "@standard/rules@^0.1": "-", "@standard/rules": "0.1.0" } } }\n`

describe("pipeline: baseline growth when the base's overrides don't say which standard pnpm installs", () => {
  it.effect("growth is an error, even for a rule newer than the version the base declares, and a warning names the overrides", () =>
    Effect.gen(function*() {
      const found = yield* growthOver("", AMBIGUOUS)
      expect(found).toEqual([
        GROWTH,
        expect.objectContaining({
          rule: "baseline-growth",
          file: BASELINE_FILE,
          severity: "warning",
          message: "baseline growth checked with no rule counted as new: the base's overrides don't say which standard pnpm installs",
          fix: expect.stringContaining(
            `package.json:1 pnpm.overrides "@standard/rules@^0.1": "-"; package.json:1 pnpm.overrides "@standard/rules": "0.1.0"`
          )
        })
      ])
      expect(exitCode(found)).toBe(1)
    }))

  it.effect("with no growth, only the warning, which fails nothing", () =>
    Effect.gen(function*() {
      expect(exitCode(yield* growthOver("", AMBIGUOUS, { [BASELINE_FILE]: BASELINE }))).toBe(0)
    }))
})

describe("pipeline: catalog", () => {
  it.effect("a rule with no doc fails with MissingCatalogEntry", () =>
    withEngine([{ ...finding("error", "src/a.ts", 1), rule: "undocumented" }], (d) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options(), d))
        expect(error._tag).toBe("MissingCatalogEntry")
      })).pipe(Effect.provide(platform())))
})

/** run's exit code for argv, with one fake engine giving findings. */
const exit = (argv: ReadonlyArray<string>, findings: ReadonlyArray<Finding>) =>
  withEngine(findings, (d) => run(argv, d)).pipe(
    Effect.provide(Layer.mergeAll(platform(), NodeServices.layer))
  )

describe("run", () => {
  it.effect("no findings → 0; warnings only → 0; an error → 1", () =>
    Effect.gen(function*() {
      expect(yield* exit(["--root", ROOT], [])).toBe(0)
      expect(yield* exit(["--root", ROOT], [finding("warning", "src/a.ts", 1)])).toBe(0)
      expect(yield* exit(["--root", ROOT, "--warnings"], [finding("warning", "src/a.ts", 1)])).toBe(0)
      expect(yield* exit(["--root", ROOT, "--format", "json"], [finding("error", "src/a.ts", 1)])).toBe(1)
    }))

  it.effect("a failure that stops check → 2", () =>
    Effect.gen(function*() {
      expect(yield* exit(["--root", ROOT], [{ ...finding("error", "src/a.ts", 1), rule: "undocumented" }])).toBe(2)
      expect(yield* exit(["--root", ROOT, "--affected", "--save-baseline"], [])).toBe(2)
    }))

  it.effect("flag errors → 2: --rule without --save-baseline, an unknown format", () =>
    Effect.gen(function*() {
      expect(yield* exit(["--root", ROOT, "--rule", "fake:error"], [])).toBe(2)
      expect(yield* exit(["--root", ROOT, "--format", "xml"], [])).toBe(2)
    }))

  it.effect("--adr without --rule, or without --save-baseline, is a usage error → 2", () =>
    Effect.gen(function*() {
      expect(yield* exit(["--root", ROOT, "--save-baseline", "--adr", ADR], [])).toBe(2)
      expect(yield* exit(["--root", ROOT, "--adr", ADR], [])).toBe(2)
    }))
})

describe("describeFailure", () => {
  it("lists every problem of an invalid map", () => {
    expect(describeFailure(new MapInvalid({ problems: ["a.mayUse names b, which is not a declared module"] }))).toBe(
      "standard.json is invalid:\n  - a.mayUse names b, which is not a declared module"
    )
  })

  it("says where standard.json was looked for and how to fix it", () => {
    const message = describeFailure(new MapMissing({ root: "/work/app" }))
    expect(message).toContain("No standard.json in /work/app")
    expect(message).toContain("--root")
  })

  it("a missing tsconfig.json says to create one that extends the base; an invalid one passes on tsc's lines", () => {
    expect(describeFailure(new TsconfigMissing({ root: "/work/app" }))).toContain(
      `{ "extends": "@standard/rules/tsconfig/base.json", "include": ["src"] }`
    )
    const invalid = describeFailure(new TsconfigInvalid({ errors: ["tsconfig.json(3,24): error TS5023: Unknown compiler option 'bogusOpt'."] }))
    expect(invalid).toContain("  tsconfig.json(3,24): error TS5023: Unknown compiler option 'bogusOpt'.")
    expect(invalid).not.toContain("bug in @standard/rules")
  })

  it("points a missing standard.json at files the package ships, not the repo's README", () => {
    const message = describeFailure(new MapMissing({ root: "/work/app" }))
    expect(message).toContain("node_modules/@standard/rules/schema/standard.schema.json")
    expect(message).toContain("node_modules/@standard/rules/docs/adr/context-map.md")
    expect(message).not.toContain("README")
  })

  it("tells a shallow CI checkout how to give the growth check its base", () => {
    const message = describeFailure(new GrowthBaseMissing({ base: "main", message: "fatal: Not a valid object name main" }))
    expect(message).toContain("merge-base of HEAD and main")
    expect(message).toContain("fetch-depth: 0")
    expect(message).toContain("--base")
    expect(message).toContain("--no-fail-on-baseline-growth")
  })

  it("tells a shallow CI checkout how to give --affected its base", () => {
    const message = describeFailure(new AffectedBaseMissing({ base: "main", message: "fatal: Not a valid object name main" }))
    expect(message).toContain("--affected compares with the merge-base of HEAD and main")
    expect(message).toContain("fetch-depth: 0")
    expect(message).toContain("--base origin/main")
    expect(message).toContain("without --affected")
  })

  it("puts --base first, says origin/<base> was tried too, and fetches the branch, not origin/<branch>", () => {
    const lines = describeFailure(new AffectedBaseMissing({ base: "main", message: "fatal: no merge base" })).split("\n")
    expect(lines[0]).toBe(
      "--affected compares with the merge-base of HEAD and main (or origin/main, when there's no local main), but git can't find one: fatal: no merge base"
    )
    expect(lines[2]).toContain("--base origin/main")
    expect(lines[3]).toContain("fetch-depth: 0")
    const remote = describeFailure(new GrowthBaseMissing({ base: "origin/develop", message: "fatal: no merge base" }))
    expect(remote).toContain("merge-base of HEAD and origin/develop, but")
    expect(remote).toContain("git fetch --unshallow origin develop")
  })

  it("says check needs a git repository and how to start one", () => {
    const message = describeFailure(new NotAGitRepo({ root: "/work/app", message: "fatal: not a git repository" }))
    expect(message).toContain("check needs a git repository, and /work/app is not inside one")
    expect(message).toContain("git init")
  })

  it("says where package.json was looked for and how to fix it", () => {
    const message = describeFailure(new PackageJsonMissing({ root: "/work/app" }))
    expect(message).toContain("No package.json in /work/app")
    expect(message).toContain("--root")
  })

  it("names the rule a catalog entry is missing for", () => {
    expect(describeFailure(new MissingCatalogEntry({ rule: "oxlint:eslint/new-rule" }))).toContain("oxlint:eslint/new-rule")
  })

  it("names the engine that failed", () => {
    expect(describeFailure(new EngineFailed({ engine: "fallow", message: "exit 2" }))).toBe("fallow could not run: exit 2")
  })

  it("names the file an invalid input came from", () => {
    expect(describeFailure(new BaselineInvalid({ file: ".standard/baseline.json", message: "bad count" }))).toBe(
      "BaselineInvalid (.standard/baseline.json): bad count"
    )
  })
})
