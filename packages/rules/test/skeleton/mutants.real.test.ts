import { expect, layer } from "@effect/vitest"
import { Context, Effect, Layer, Schema } from "effect"
import { append, git, realLayer, renderSkeleton, runOnce } from "../support/index.ts"

/**
 * mutants in a project rendered from a tagged clone and installed for real: a branch that adds an export to the
 * protocol gets fallow's mutants of it, and the wire test that round-trips it is a new test that passes 10 times.
 */

class Project extends Context.Service<Project, string>()("skeleton-mutants/Project") {
  static readonly layer = Layer.effect(Project, renderSkeleton())
}

const INDEX = "protocol/src/index.ts"

const Report = Schema.Struct({
  engine: Schema.Struct({ name: Schema.String, version: Schema.NullOr(Schema.String) }),
  mutants: Schema.Array(Schema.Struct({ file: Schema.String, status: Schema.String })),
  newTests: Schema.Array(Schema.Struct({ id: Schema.String, runs: Schema.Int, failures: Schema.Int })),
  warnings: Schema.Array(Schema.String)
})
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Report))

/**
 * The report on stdout, without pnpm's own warnings, which it prints there before it runs the bin (for a Node that
 * engines doesn't allow, say), between thin spaces.
 */
const decodeReport = (stdout: string) => decodeJson(stdout.split("\n").filter((line) => !/^\s*WARN\s/u.test(line)).join("\n"))

layer(Layer.provideMerge(Project.layer, realLayer), { timeout: 600_000 })("mutants in a generated project", (it) => {
  it.effect("a new export in protocol/src/index.ts: fallow's mutants of it, and its wire test is new and steady", () =>
    Effect.gen(function*() {
      const root = yield* Project
      // The render's install wrote the lockfile; its commit is the base, so the scratch clones can install offline.
      yield* git(root, ["add", "-A"])
      yield* git(root, ["commit", "--quiet", "-m", "lockfile"])
      const base = (yield* git(root, ["rev-parse", "HEAD"])).trim()
      yield* append(root, INDEX, "\nexport const Mode = Schema.Literal(\"on\")\n")
      yield* git(root, ["commit", "--quiet", "-am", "add Mode"])

      const run = yield* runOnce("pnpm", ["exec", "mutants", "--base", base, "--format", "json"], root)
      expect([run.code, run.stderr]).toEqual([0, ""])
      const report = decodeReport(run.stdout)
      expect(report.engine.name).toBe("fallow")
      expect(report.mutants.filter(({ file }) => file === INDEX).length).toBeGreaterThan(0)
      const mode = report.newTests.filter(({ id }) => id.startsWith("protocol/src/wire.test.ts::") && id.endsWith("Mode round-trips over the wire"))
      expect(mode.map(({ failures, runs }) => ({ runs, failures }))).toEqual([{ runs: 10, failures: 0 }])
    }))
})
