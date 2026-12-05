import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { edgesRecordings } from "../acl/fallow/testing/index.ts"
import { decode as decodeMap } from "../map/index.ts"
import { Files } from "../platform/index.ts"
import { filesLayer, ProcessCalls, processLayer } from "../platform/testing/index.ts"
import { check, unused } from "./index.ts"

const repo = fileURLToPath(new URL("../../../../", import.meta.url))
const cleanJson = readFileSync(`${repo}fixtures/clean/standard.json`, "utf8")

// P1's worked example, written the way a consumer's standard.json is laid out.
const exampleJson = `{ "modules": {
    "billing": { "path": "src/billing", "mayUse": ["ledger", "platform"] },
    "ledger":  { "path": "src/ledger",  "mayUse": ["platform"] },
    "platform":{ "path": "src/platform","mayUse": [] } } }
`

describe("edges unused", () => {
  it.effect("billing may use ledger with no import → one finding at billing's mayUse line", () =>
    Effect.gen(function*() {
      const map = yield* decodeMap(exampleJson)
      const used = [{ from: "billing", to: "platform" }, { from: "ledger", to: "platform" }]
      expect(unused(map, used, exampleJson)).toEqual([{
        engine: "standard",
        rule: "unused-dependency",
        file: "standard.json",
        line: 2,
        col: 52,
        severity: "error",
        message: "billing may use ledger but imports nothing from it.",
        fix: "Remove ledger from billing.mayUse in standard.json."
      }])
    }))

  it.effect("clean's map with its used edges → []", () =>
    Effect.gen(function*() {
      const map = yield* decodeMap(cleanJson)
      expect(unused(map, [{ from: "billing", to: "platform" }], cleanJson)).toEqual([])
    }))

  it.effect("every unused entry is reported at its own position, across lines", () =>
    Effect.gen(function*() {
      const json = `{
  "modules": {
    "a": {
      "path": "src/a",
      "mayUse": [
        "b",
        "c"
      ]
    },
    "b": { "path": "src/b", "mayUse": [] },
    "c": { "path": "src/c", "mayUse": [] }
  }
}
`
      const map = yield* decodeMap(json)
      expect(unused(map, [], json).map((f) => [f.message, f.line, f.col])).toEqual([
        ["a may use b but imports nothing from it.", 6, 9],
        ["a may use c but imports nothing from it.", 7, 9]
      ])
    }))

  it.effect("an edge used only in the other direction doesn't count", () =>
    Effect.gen(function*() {
      const map = yield* decodeMap(cleanJson)
      expect(unused(map, [{ from: "platform", to: "billing" }], cleanJson).map((f) => f.message)).toEqual([
        "billing may use platform but imports nothing from it."
      ])
    }))
})

describe("edges check", () => {
  it.effect("reads the whole project's edges through acl/fallow, never narrowed, and compares them with the map", () =>
    Effect.gen(function*() {
      const map = yield* decodeMap(cleanJson)
      expect(yield* check(map, cleanJson, "/fixture")).toEqual([])
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls.map((call) => call.args[0])).toEqual(["architecture"])
      expect(calls.flatMap((call) => call.args)).not.toContain("--changed-since")
    }).pipe(Effect.provide(Layer.mergeAll(processLayer(() => edgesRecordings.clean), filesLayer({})))))

  it.effect("the worktrees' folders are left out of the edges run", () =>
    Effect.gen(function*() {
      const map = yield* decodeMap(cleanJson)
      expect(yield* check(map, cleanJson, "/fixture", ["wt"])).toEqual([])
      const written = JSON.parse(yield* (yield* Files).read("/fixture/.standard/fallow-edges.json"))
      expect(written.ignorePatterns).toEqual(["wt/**"])
    }).pipe(Effect.provide(Layer.mergeAll(processLayer(() => edgesRecordings.clean), filesLayer({})))))
})
