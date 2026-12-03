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

  it.effect("edges-unused → one unused-dependency at tools' mayUse entry", () =>
    Effect.gen(function*() {
      expect(yield* run("violations/edges-unused")).toEqual([{
        engine: "standard",
        rule: "unused-dependency",
        file: "standard.json",
        line: 5,
        col: 51,
        severity: "error",
        message: "tools may use platform but imports nothing from it.",
        fix: "Remove platform from tools.mayUse in standard.json."
      }])
    }).pipe(Effect.provide(realLayer)))
})
