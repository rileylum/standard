import { Effect, Layer, Option, Ref } from "effect"
import type { Engine, EngineContext, Finding, TsconfigReport } from "../../findings/index.ts"
import { GitFailed } from "../../platform/index.ts"
import { filesLayer, gitLayer, processLayer } from "../../platform/testing/index.ts"
import type { Options, RunDeps } from "../index.ts"

/** What the cli's tests share: a fake project and docs, a fake engine, and the platform the pipeline sees over them. */

export const ROOT = "/project"
export const DOCS = "/pkg/docs"
/** An ADR the project holds (as setup.files), for --save-baseline --rule. */
export const ADR = "docs/adr/why.md"

export const doc = (id: string) => `---\nid: ${id}\nfix: Fix ${id}.\nadr: testing\nsince: 0.1.0\n---\n# ${id}\n`

const docs = {
  [`${DOCS}/adr/testing.md`]: "# testing\n",
  [`${DOCS}/rules/fake/error.md`]: doc("fake:error"),
  [`${DOCS}/rules/fake/warning.md`]: doc("fake:warning"),
  [`${DOCS}/rules/standard/missing-module.md`]: doc("standard:missing-module"),
  [`${DOCS}/rules/standard/baseline-growth.md`]: doc("standard:baseline-growth"),
  [`${DOCS}/rules/standard/baseline-unexplained.md`]: doc("standard:baseline-unexplained"),
  [`${DOCS}/rules/effect/floatingEffect.md`]: doc("effect:floatingEffect"),
  [`${DOCS}/rules/effect/unstableApiUsage.md`]: doc("effect:unstableApiUsage")
}

const project = {
  [`${ROOT}/standard.json`]: `{ "modules": { "app": { "path": "src/app", "mayUse": [] } } }\n`,
  [`${ROOT}/package.json`]: `{ "devDependencies": { "typescript": "7.0.2" } }\n`,
  [`${ROOT}/src/app/index.ts`]: "export const app = 1\n"
}

export const finding = (rule: "error" | "warning", file: string, line: number): Finding => ({
  engine: "fake",
  rule,
  file,
  line,
  severity: rule,
  message: `a ${rule}`
})

/** An engine that returns findings and records every context it was run with. */
export const fakeEngine = (calls: Ref.Ref<ReadonlyArray<EngineContext>>, findings: ReadonlyArray<Finding>): Engine => ({
  name: "fake",
  run: (ctx) => Ref.update(calls, (all) => [...all, ctx]).pipe(Effect.as(findings))
})

export const options = (overrides: Partial<Options> = {}): Options => ({
  root: ROOT,
  affected: false,
  complexity: false,
  base: "main",
  saveBaseline: false,
  rule: Option.none(),
  adr: Option.none(),
  failOnBaselineGrowth: false,
  ...overrides
})

/** The tsconfig check's report for a project whose tsconfig.json takes every file and extends nothing local. */
export const tsconfigReport: TsconfigReport = {
  findings: [],
  files: Option.some(["src/app/index.ts"]),
  unchecked: [],
  configs: ["tsconfig.json", "tsconfig.base.json"]
}

export const deps = (engine: Engine, tsconfig: TsconfigReport = tsconfigReport): RunDeps => ({
  engines: () => Effect.succeed([engine]),
  tsconfig: () => Effect.succeed(tsconfig),
  complexity: () => Effect.succeed({ functions: [], oxlintOnly: [] }),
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
  /** Paths git lists as untracked, relative to the root; give their content in files. */
  readonly untracked?: ReadonlyArray<string>
  /** The linked worktrees under the root, relative to it (Git.worktrees gives them under ROOT). */
  readonly worktrees?: ReadonlyArray<string>
  /** What --affected finds changed and deleted since the merge-base; by default src/app/index.ts changed, none deleted. */
  readonly changed?: ReadonlyArray<string>
  readonly deleted?: ReadonlyArray<string>
}

const without = (files: Record<string, string>, omit: ReadonlyArray<string>) =>
  Object.fromEntries(Object.entries(files).filter(([path]) => !omit.includes(path)))

/** The platform as the pipeline sees it: Files over project + docs, a scripted Git, and fallow's edges pass empty. */
export const platform = (setup: Setup = {}) =>
  Layer.mergeAll(
    filesLayer(without({ ...docs, ...project, ...setup.files }, setup.omit ?? [])),
    gitLayer({
      tracked: () => Effect.succeed(Object.keys(project).map((path) => path.slice(ROOT.length + 1))),
      untracked: () => Effect.succeed(setup.untracked ?? []),
      worktrees: () => Effect.succeed((setup.worktrees ?? []).map((folder) => `${ROOT}/${folder}`)),
      locate: () => Effect.succeed({ toplevel: ROOT, gitDir: `${ROOT}/.git`, commonDir: `${ROOT}/.git`, prefix: "" }),
      mergeBase: () =>
        setup.noMergeBase === true
          ? Effect.fail(new GitFailed({ args: ["merge-base", "HEAD", "main"], message: "fatal: Not a valid object name main" }))
          : Effect.succeed("base-sha"),
      changedFiles: () => Effect.succeed(setup.changed ?? ["src/app/index.ts"]),
      deletedFiles: () => Effect.succeed(setup.deleted ?? []),
      show: (_root, _ref, path) => Effect.succeed(Option.fromNullishOr(setup.atBase?.[path]))
    }),
    processLayer(() => ({ code: 0, stdout: `{"boundary_violations":[]}`, stderr: "" }))
  )

export const withEngine = <A, E, R>(
  findings: ReadonlyArray<Finding>,
  body: (deps: RunDeps, calls: Ref.Ref<ReadonlyArray<EngineContext>>) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function*() {
    const calls = yield* Ref.make<ReadonlyArray<EngineContext>>([])
    return yield* body(deps(fakeEngine(calls, findings)), calls)
  })
