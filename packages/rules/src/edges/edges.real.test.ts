import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { decode as decodeMap } from "../map/index.ts"
import { Files } from "../platform/index.ts"
import { copyFixture, realLayer } from "../../test/support/index.ts"
import { check } from "./index.ts"

const run = (fixture: string) =>
  Effect.gen(function*() {
    const root = yield* copyFixture(fixture)
    const source = yield* (yield* Files).read(`${root}/standard.json`)
    return yield* check(yield* decodeMap(source), source, root)
  })

describe("edges on fixture copies through real fallow", () => {
  it.effect("clean → []", () =>
    Effect.gen(function*() {
      expect(yield* run("clean")).toEqual([])
    }).pipe(Effect.provide(realLayer)))

  it.effect("edges-unused → one unused-dependency at platform's mayUse entry", () =>
    Effect.gen(function*() {
      expect(yield* run("violations/edges-unused")).toEqual([{
        engine: "standard",
        rule: "unused-dependency",
        file: "standard.json",
        line: 4,
        col: 54,
        severity: "error",
        message: "platform may use billing but imports nothing from it.",
        fix: "Remove billing from platform.mayUse in standard.json."
      }])
    }).pipe(Effect.provide(realLayer)))
})
