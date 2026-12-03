import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { check, commitAll, copyFixture, read, realLayer, rulesOf, write } from "../support/index.ts"

/**
 * The check binary, end to end: what a project can write into its own tree that would hide code from the checks, and
 * that check reports instead.
 */

describe("a disable comment is reported once, as what it is", () => {
  it.effect("an oxlint-disable comment that hides nothing → only standard:inline-suppression, not oxlint:parse-error", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const file = "src/billing/index.ts"
      const text = yield* read(`${root}/${file}`)
      yield* write(root, file, `// ${["oxlint", "disable-next-line"].join("-")} no-console\n${text}`)
      yield* commitAll(root, "an unused disable comment")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toEqual(["standard:inline-suppression"])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("a JSDoc visibility tag doesn't hide an unused export", () => {
  for (const tag of ["@internal", "@public", "@alpha", "@beta"]) {
    it.effect(`${tag} on the unused export → still fallow:unused-export`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture("violations/fallow-unused-export")
        const file = "src/platform/index.ts"
        const text = yield* read(`${root}/${file}`)
        yield* write(root, file, text.replace("/** Exported, but no module imports it. */", `/** ${tag} */`))
        yield* commitAll(root, `tag the export ${tag}`)
        const run = yield* check(root, ["--format", "json"])
        expect(rulesOf(run)).toEqual(["fallow:unused-export"])
        expect(run.code).toBe(1)
      }).pipe(Effect.scoped, Effect.provide(realLayer)))
  }
})
