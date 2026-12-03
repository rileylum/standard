import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Ref } from "effect"
import { BASELINE_FILE, BaselineInvalid, encode } from "../baseline/index.ts"
import type { Baseline } from "../baseline/index.ts"
import { MissingCatalogEntry } from "../catalog/index.ts"
import { EngineFailed, TsconfigInvalid, TsconfigMissing } from "../findings/index.ts"
import type { Engine, EngineContext, Finding, TsconfigReport } from "../findings/index.ts"
import { MapInvalid, MapMissing } from "../map/index.ts"
import { NotAGitRepo } from "../affected/index.ts"
import { PackageJsonMissing } from "../pins/index.ts"
import { Files, GitFailed } from "../platform/index.ts"
import { filesLayer, gitLayer, processLayer } from "../platform/testing/index.ts"
import { AffectedBaseMissing, describeFailure, describeSave, GrowthBaseMissing, pipeline, run } from "./index.ts"
import type { Options, RunDeps } from "./index.ts"

const ROOT = "/project"
const DOCS = "/pkg/docs"

const doc = (id: string) => `---\nid: ${id}\nfix: Fix ${id}.\nadr: testing\nsince: 0.1.0\n---\n# ${id}\n`

const docs = {
  [`${DOCS}/adr/testing.md`]: "# testing\n",
  [`${DOCS}/rules/fake/error.md`]: doc("fake:error"),
  [`${DOCS}/rules/fake/warning.md`]: doc("fake:warning"),
  [`${DOCS}/rules/standard/missing-module.md`]: doc("standard:missing-module"),
  [`${DOCS}/rules/standard/baseline-growth.md`]: doc("standard:baseline-growth"),
  [`${DOCS}/rules/effect/floatingEffect.md`]: doc("effect:floatingEffect"),
  [`${DOCS}/rules/effect/unstableApiUsage.md`]: doc("effect:unstableApiUsage")
}

const project = {
  [`${ROOT}/standard.json`]: `{ "modules": { "app": { "path": "src/app", "mayUse": [] } } }\n`,
  [`${ROOT}/package.json`]: `{ "devDependencies": { "typescript": "7.0.2" } }\n`,
  [`${ROOT}/src/app/index.ts`]: "export const app = 1\n"
}

const finding = (rule: "error" | "warning", file: string, line: number): Finding => ({
  engine: "fake",
  rule,
  file,
  line,
  severity: rule,
  message: `a ${rule}`
})

/** An engine that returns findings and records every context it was run with. */
const fakeEngine = (calls: Ref.Ref<ReadonlyArray<EngineContext>>, findings: ReadonlyArray<Finding>): Engine => ({
  name: "fake",
  run: (ctx) => Ref.update(calls, (all) => [...all, ctx]).pipe(Effect.as(findings))
})

const options = (overrides: Partial<Options> = {}): Options => ({
  root: ROOT,
  affected: false,
  base: "main",
  saveBaseline: false,
  rule: Option.none(),
  failOnBaselineGrowth: false,
  ...overrides
})

/** The tsconfig check's report for a project whose tsconfig.json takes every file and extends nothing local. */
const tsconfigReport: TsconfigReport = {
  findings: [],
  files: Option.some(["src/app/index.ts"]),
  unchecked: [],
  configs: ["tsconfig.json", "tsconfig.base.json"]
}

const deps = (engine: Engine, tsconfig: TsconfigReport = tsconfigReport): RunDeps => ({
  engines: () => Effect.succeed([engine]),
  tsconfig: () => Effect.succeed(tsconfig),
  docsDir: DOCS,
  displayDir: "node_modules/@standard/rules/docs",
  version: "0.1.0",
  typescript: "7.0.2",
  effectSeverities: Effect.succeed(new Map([["effect:floatingEffect", "error"], ["effect:unstableApiUsage", "warning"]])),
  ci: false
})

interface Setup {
  readonly files?: Record<string, string>
  /** Files at the base ref, by path relative to the root. */
  readonly atBase?: Record<string, string>
  /** Set when git can't find a merge-base, as in a shallow clone. */
  readonly noMergeBase?: boolean
  /** Project files to leave out. */
  readonly omit?: ReadonlyArray<string>
}

const without = (files: Record<string, string>, omit: ReadonlyArray<string>) =>
  Object.fromEntries(Object.entries(files).filter(([path]) => !omit.includes(path)))

/** The platform as the pipeline sees it: Files over project + docs, a scripted Git, and fallow's edges pass empty. */
const platform = (setup: Setup = {}) =>
  Layer.mergeAll(
    filesLayer(without({ ...docs, ...project, ...setup.files }, setup.omit ?? [])),
    gitLayer({
      tracked: () => Effect.succeed(Object.keys(project).map((path) => path.slice(ROOT.length + 1))),
      untracked: () => Effect.succeed([]),
      mergeBase: () =>
        setup.noMergeBase === true
          ? Effect.fail(new GitFailed({ args: ["merge-base", "HEAD", "main"], message: "fatal: Not a valid object name main" }))
          : Effect.succeed("base-sha"),
      changedFiles: () => Effect.succeed(["src/app/index.ts"]),
      deletedFiles: () => Effect.succeed([]),
      show: (_root, _ref, path) => Effect.succeed(Option.fromNullishOr(setup.atBase?.[path]))
    }),
    processLayer(() => ({ code: 0, stdout: `{"boundary_violations":[]}`, stderr: "" }))
  )

const withEngine = <A, E, R>(
  findings: ReadonlyArray<Finding>,
  body: (deps: RunDeps, calls: Ref.Ref<ReadonlyArray<EngineContext>>) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function*() {
    const calls = yield* Ref.make<ReadonlyArray<EngineContext>>([])
    return yield* body(deps(fakeEngine(calls, findings)), calls)
  })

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

describe("pipeline: catalog and baseline", () => {
  it.effect("a rule with no doc fails with MissingCatalogEntry", () =>
    withEngine([{ ...finding("error", "src/a.ts", 1), rule: "undocumented" }], (d) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options(), d))
        expect(error._tag).toBe("MissingCatalogEntry")
      })).pipe(Effect.provide(platform())))

  it.effect("the baseline in the tree hides what it covers", () =>
    withEngine([finding("warning", "src/a.ts", 1), finding("error", "src/b.ts", 1)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings.map((f) => f.file)).toEqual(["src/b.ts"])
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/${BASELINE_FILE}`]: encode({
              version: 1,
              counts: { "fake:warning": { "src/a.ts": 1 } }
            })
          }
        }))
      ))

  it.effect("--save-baseline writes the baseline and applies it", () =>
    withEngine([finding("error", "src/a.ts", 1), finding("error", "src/a.ts", 2)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options({ saveBaseline: true }), d)
        const expected: Baseline = { version: 1, counts: { "fake:error": { "src/a.ts": 2 } } }
        expect(outcome.findings).toEqual([])
        expect(outcome.saved).toEqual(Option.some(expected))
        expect(yield* (yield* Files).read(`${ROOT}/${BASELINE_FILE}`)).toBe(encode(expected))
      })).pipe(Effect.provide(platform())))

})

describe("pipeline: --save-baseline", () => {
  it.effect("--save-baseline that stops on the growth check's missing merge-base writes no baseline", () =>
    withEngine([finding("warning", "src/a.ts", 1)], (d) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, failOnBaselineGrowth: true }), d))
        expect(error._tag).toBe("GrowthBaseMissing")
        expect(yield* (yield* Files).exists(`${ROOT}/${BASELINE_FILE}`)).toBe(false)
      })).pipe(Effect.provide(platform({ noMergeBase: true }))))

  it.effect("--save-baseline --rule: an id the catalog doesn't know is refused before any engine runs", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, rule: Option.some("oxlint:nosuch/rule") }), d))
        expect(error._tag).toBe("SaveRefused")
        expect(describeFailure(error)).toContain("no rule has that id")
        expect(yield* Ref.get(calls)).toEqual([])
        expect(yield* (yield* Files).exists(`${ROOT}/${BASELINE_FILE}`)).toBe(false)
      })).pipe(Effect.provide(platform())))

  it.effect("--save-baseline --rule: a rule that can't be baselined is refused (standard:*, an Effect error)", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        for (const rule of ["standard:missing-module", "effect:floatingEffect"]) {
          const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, rule: Option.some(rule) }), d))
          expect(describeFailure(error)).toContain("can't be baselined")
        }
        const saved = yield* pipeline(options({ saveBaseline: true, rule: Option.some("effect:unstableApiUsage") }), d)
        expect(Option.isSome(saved.saved)).toBe(true)
      })).pipe(Effect.provide(platform())))

  it.effect("--save-baseline with --affected is refused before any engine runs", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, affected: true }), d))
        expect(error._tag).toBe("SaveRefused")
        expect(yield* Ref.get(calls)).toEqual([])
      })).pipe(Effect.provide(platform())))

  it.effect("growth: a count above the base ref's → one standard:baseline-growth, catalogued", () =>
    withEngine([finding("warning", "src/a.ts", 1), finding("warning", "src/a.ts", 2)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options({ saveBaseline: true, failOnBaselineGrowth: true }), d)
        expect(outcome.findings).toEqual([expect.objectContaining({
          engine: "standard",
          rule: "baseline-growth",
          file: BASELINE_FILE,
          fix: "Fix standard:baseline-growth."
        })])
      })).pipe(
        Effect.provide(platform({
          atBase: {
            "package.json": `{ "devDependencies": { "typescript": "7.0.2", "@standard/rules": "workspace:*" } }\n`,
            [BASELINE_FILE]: encode({ version: 1, counts: { "fake:warning": { "src/a.ts": 1 } } })
          }
        }))
      ))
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
})

describe("describeSave", () => {
  const saved: Baseline = { version: 1, counts: { "fake:warning": { "src/a.ts": 2, "src/b.ts": 1 } } }

  it("lists each rule the saved baseline allows", () => {
    expect(describeSave(saved, Option.none())).toBe(
      "Saved .standard/baseline.json. It allows:\n  fake:warning: 3 findings in 2 files"
    )
    expect(describeSave({ version: 1, counts: {} }, Option.none())).toContain("allows none")
  })

  it("with --rule, says what that rule now allows", () => {
    expect(describeSave(saved, Option.some("fake:warning"))).toBe(
      "Saved .standard/baseline.json: it allows fake:warning: 3 findings in 2 files; the other rules' counts are unchanged."
    )
    expect(describeSave(saved, Option.some("fake:error"))).toContain("fake:error has no findings in this run")
  })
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
