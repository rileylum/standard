import { describe, expect, it } from "@effect/vitest"
import { narrows } from "./index.ts"

interface Module {
  readonly path: string
  readonly mayUse: ReadonlyArray<string>
  readonly vendored?: ReadonlyArray<string>
  readonly entries?: ReadonlyArray<string>
}

const map = (modules: Readonly<Record<string, Module>>): string => JSON.stringify({ modules })

const b: Module = { path: "src/b", mayUse: [] }
const old = map({ a: { path: "src/a", mayUse: ["b"] }, b })

describe("narrows: the P1 subset test", () => {
  it("an edge removed narrows", () => {
    expect(narrows(old, map({ a: { path: "src/a", mayUse: [] }, b }))).toBe(true)
  })

  it("a module and its last use removed narrows", () => {
    expect(narrows(old, map({ a: { path: "src/a", mayUse: [] } }))).toBe(true)
  })

  it("a map that doesn't decode doesn't narrow: a may use an undeclared b", () => {
    expect(narrows(old, map({ a: { path: "src/a", mayUse: ["b"] } }))).toBe(false)
  })

  it("a module plus an edge to it widens", () => {
    expect(narrows(old, map({ a: { path: "src/a", mayUse: ["b", "c"] }, b, c: { path: "src/c", mayUse: [] } }))).toBe(false)
  })

  it("a moved path widens", () => {
    expect(narrows(old, map({ a: { path: "src/x", mayUse: ["b"] }, b }))).toBe(false)
  })

  it("a vendored exemption removed narrows", () => {
    const vendored = map({ v: { path: "src/v", mayUse: [], vendored: ["src/v/up"] } })
    expect(narrows(vendored, map({ v: { path: "src/v", mayUse: [] } }))).toBe(true)
  })

  it("invalid JSON in next doesn't narrow", () => {
    expect(narrows(old, "{ not json")).toBe(false)
  })

  it("the same map narrows; no old map, or none next (deleted), doesn't", () => {
    expect(narrows(old, old)).toBe(true)
    expect(narrows(undefined, old)).toBe(false)
    expect(narrows(old, undefined)).toBe(false)
  })

  it("an entry added widens, and one removed narrows", () => {
    const one = map({ e: { path: "src/e", mayUse: [], entries: ["src/e/main.ts"] } })
    const two = map({ e: { path: "src/e", mayUse: [], entries: ["src/e/main.ts", "src/e/other.ts"] } })
    expect(narrows(one, two)).toBe(false)
    expect(narrows(two, one)).toBe(true)
  })
})
