import { describe, expect, it } from "@effect/vitest"
import { workspace } from "./index.ts"

/** The overrides, the globs and what can't be read (its line and kind) in a pnpm-workspace.yaml made of these lines. */
const read = (...lines: ReadonlyArray<string>) => {
  const { overrides, packages, unreadable } = workspace(lines.join("\n"))
  return [
    ...overrides.map(({ key, spec }) => `${key}=${spec}`),
    ...packages.map(({ glob }) => glob),
    ...unreadable.map(({ kind, line, scope }) => `${line}: ${kind ?? scope}`)
  ]
}

/** A mapping that is tagged and has its anchor again on the one it merges, named once both have closed. */
const tagged = (tag: string) => [`x: ${tag} &a { <<: &a { left-pad: ^1.1.0 }, left-pad: 1.1.0 }`, "overrides: *a"]

/** What an alias names, as pnpm 10.32.1 reads each of these files (pnpm config get overrides, or its parser's packages:). */
describe("spec.workspace: an anchor used again inside its own node", () => {
  it("names the outer node again once that closes, so none of its overrides is missed", () => {
    expect(workspace("x: &a { left-pad: ^1.1.0, <<: &a {} }\noverrides: *a")).toEqual({
      packages: [],
      overrides: [{ key: "left-pad", name: "left-pad", spec: "^1.1.0", line: 1 }],
      unreadable: []
    })
    expect(read("x: &a", "  left-pad: ^1.1.0", "  <<: &a { foo: 1.0.0 }", "overrides: *a")).toEqual(["left-pad=^1.1.0", "foo=1.0.0"])
    // Under a plain key, the inner mapping isn't a version, so it is an unreadable entry beside the override.
    expect(read("x: &a { left-pad: ^1.1.0, y: &a {} }", "overrides: *a")).toEqual(["left-pad=^1.1.0", "1: entry"])
    expect(read("x: &a { left-pad: &a 1.0.0 }", "overrides: *a")).toEqual(["left-pad=1.0.0"])
    expect(read("x: &a [ &a apps/* ]", "packages: *a")).toEqual(["apps/*"])
    expect(read("x: &a", "  - &a apps/*", "  - libs/*", "packages: *a")).toEqual(["apps/*", "libs/*"])
  })

  it("names the inner node until then", () => {
    expect(read("x: &a { foo: &a 1.0.0, bar: *a }", "overrides: *a")).toEqual(["foo=1.0.0", "bar=1.0.0"])
    expect(read("overrides: &a { foo: 1.0.0, <<: [&a { bar: 2.0.0 }, *a], baz: &a 3.0.0, qux: *a }")).toEqual([
      "foo=1.0.0",
      "bar=2.0.0",
      "baz=3.0.0",
      "qux=3.0.0"
    ])
  })

  it("names each outer node in turn as it closes, until a later node takes the name", () => {
    const nested = "x: &a { foo: 1.0.0, <<: &a { bar: 2.0.0, <<: &a { baz: 3.0.0 } } }"
    expect(read(nested, "overrides: *a")).toEqual(["foo=1.0.0", "bar=2.0.0", "baz=3.0.0"])
    expect(read(nested, "y: &a { qux: 4.0.0 }", "overrides: *a")).toEqual(["qux=4.0.0"])
  })

  it("stays with the inner node when the outer one's tag is a lone !, unless a %TAG line gives that a meaning", () => {
    expect(read(...tagged("!!map"))).toEqual(["left-pad=1.1.0"])
    expect(read(...tagged("!"))).toEqual(["left-pad=^1.1.0"])
    expect(read("x: &a !", "  <<: &a { left-pad: ^1.1.0 }", "  left-pad: 1.1.0", "overrides: *a")).toEqual(["left-pad=^1.1.0"])
    expect(read("x: [! &a [&a apps/*]]", "packages: [*a]")).toEqual(["apps/*"])
    expect(read("%TAG ! tag:yaml.org,2002:map", "---", ...tagged("!"))).toEqual(["left-pad=1.1.0"])
  })
})

describe("spec.workspace: an anchor on an ordered map's item", () => {
  it("can't be followed, so an alias to it is unreadable rather than read as an earlier node", () => {
    const earlier = "w: &a { left-pad: 1.1.0 }"
    expect(read(earlier, "x: !!omap [ &a { left-pad: ^1.1.0 } ]", "overrides: *a")).toEqual(["3: parse"])
    expect(read(earlier, "x: !!pairs", "  - &a", "    left-pad: ^1.1.0", "overrides: *a")).toEqual(["5: parse"])
  })

  it("is its key's when the item has no braces, and a node around the list still gets its own back", () => {
    expect(read("x: !!omap [ &a foo: 1 ]", "packages: [*a]")).toEqual(["foo"])
    expect(read("x: &a { left-pad: ^1.1.0, y: !!omap [ &a { k: 1 } ] }", "overrides: *a")).toEqual(["left-pad=^1.1.0", "1: entry"])
  })
})
