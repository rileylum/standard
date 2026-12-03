import { describe, expect, it } from "@effect/vitest"
import { effectiveOverrides, installedSpec, overriddenName, workspaceOverrides } from "./index.ts"

const GIT = "git+ssh://git@example.com/org/standard.git"

describe("spec.overriddenName", () => {
  it("is the last segment after >, without an @<range> selector, scoped names included", () => {
    expect(["foo", "foo@1", "@s/x", "@s/x@^1", "a>b@2", "@s/p@1>@s/q@2", "x@>=1", "x@<2 || >3"].map(overriddenName)).toEqual([
      "foo",
      "foo",
      "@s/x",
      "@s/x",
      "b",
      "@s/q",
      "x",
      "x"
    ])
  })
})

describe("spec.workspaceOverrides", () => {
  it("reads the block under the top-level overrides key: plain and quoted keys and values, comments, line numbers", () => {
    const text = [
      "packages:",
      "  - packages/*",
      "overrides:",
      "  # pinned for the audit",
      "  foo: 1.2.3",
      `  "@standard/rules": "${GIT}#v0.1.0&path:packages/rules"`,
      "",
      "  'bar@1>baz': '2.0.0' # a comment",
      `  qux: ${GIT}#main   # a plain value keeps the # glued to it`,
      "  it's: \"$it's\"",
      "onlyBuiltDependencies:",
      "  - fallow"
    ].join("\n")
    expect(workspaceOverrides(text)).toEqual({
      overrides: [
        { key: "foo", name: "foo", spec: "1.2.3", line: 5 },
        { key: "@standard/rules", name: "@standard/rules", spec: `${GIT}#v0.1.0&path:packages/rules`, line: 6 },
        { key: "bar@1>baz", name: "baz", spec: "2.0.0", line: 8 },
        { key: "qux", name: "qux", spec: `${GIT}#main`, line: 9 },
        { key: "it's", name: "it's", spec: "$it's", line: 10 }
      ],
      unreadable: []
    })
  })

  it("no overrides key, or an empty flow mapping, is no overrides; CRLF line ends read the same", () => {
    expect(workspaceOverrides("packages:\n  - a\n")).toEqual({ overrides: [], unreadable: [] })
    expect(workspaceOverrides("overrides: {} # none yet\n")).toEqual({ overrides: [], unreadable: [] })
    expect(workspaceOverrides("overrides:\r\n  foo: 1.2.3\r\n").overrides).toEqual([
      { key: "foo", name: "foo", spec: "1.2.3", line: 2 }
    ])
  })

  it("fails closed: flow style, nested mappings, anchors, block scalars and reserved starts are unreadable, with their lines", () => {
    expect(workspaceOverrides("overrides: { foo: ^1.0.0 }\n")).toEqual({
      overrides: [],
      unreadable: [{ line: 1, text: "overrides: { foo: ^1.0.0 }", scope: "entry" }]
    })
    const text = [
      "overrides:",
      "  foo:",
      "    bar: 1.0.0",
      "  baz: &pin 1.0.0",
      "  qux: |",
      "  @s/x: 1.0.0",
      "  dash: -",
      String.raw`  bad: "\q"`,
      "  ok: 1.0.0"
    ].join("\n")
    const read = workspaceOverrides(text)
    expect(read.overrides).toEqual([{ key: "ok", name: "ok", spec: "1.0.0", line: 9 }])
    expect(read.unreadable.map((entry) => entry.line)).toEqual([2, 3, 4, 5, 6, 7, 8])
  })
})

/** The unreadable lines of a pnpm-workspace.yaml made of these lines, with their scope. */
const unreadableAt = (...lines: ReadonlyArray<string>) =>
  workspaceOverrides(lines.join("\n")).unreadable.map((entry) => [entry.line, entry.scope])

describe("spec.workspaceOverrides: a top level it can't see every key of fails closed", () => {
  it("a flow document, an indented one, or a second document, though pnpm reads them all", () => {
    expect(unreadableAt("{ overrides: { effect: 3.22.6 } }")).toEqual([[1, "document"]])
    expect(unreadableAt("# workspace", "  packages:", "    - a", "  overrides:", "    effect: 3.22.6")).toEqual([[2, "document"]])
    expect(unreadableAt("packages:", "  - a", "---", "overrides:", "  effect: 3.22.6")).toEqual([[3, "document"]])
  })

  it("a key it can't name, such as an escape or a merge key, or overrides twice", () => {
    expect(unreadableAt(String.raw`"\x6fverrides":`, "  effect: 3.22.6")).toEqual([[1, "document"]])
    expect(unreadableAt("packages:", "  - a", "<<: { overrides: { effect: 3.22.6 } }")).toEqual([[3, "document"]])
    expect(unreadableAt("overrides:", "  a: 1.0.0", "overrides:", "  effect: 3.22.6")).toEqual([[3, "document"]])
  })

  it("overrides holding a sequence is unreadable; unindented sequence items elsewhere, markers and a BOM are fine", () => {
    expect(unreadableAt("overrides:", "- effect")).toEqual([[2, "entry"]])
    const text = ["\uFEFF%YAML 1.2", "---", "packages:", "- packages/*", '"\u006fverrides":', "  foo: 1.0.0", "..."].join("\n")
    expect(workspaceOverrides(text)).toEqual({ overrides: [{ key: "foo", name: "foo", spec: "1.0.0", line: 6 }], unreadable: [] })
  })
})

describe("spec.effectiveOverrides", () => {
  const yaml = [{ key: "a", name: "a", spec: "4.0.0" }]

  it("package.json's resolutions and pnpm.overrides together, pnpm.overrides winning a key", () => {
    const manifest = { resolutions: { a: "1.0.0", b: "2.0.0" }, pnpm: { overrides: { a: "3.0.0" } } }
    expect(effectiveOverrides(manifest, yaml).map((override) => [override.key, override.spec])).toEqual([
      ["a", "3.0.0"],
      ["b", "2.0.0"]
    ])
  })

  it("pnpm-workspace.yaml's only when package.json holds none, as pnpm 10 applies them", () => {
    expect(effectiveOverrides({}, yaml)).toEqual(yaml)
    expect(effectiveOverrides({ pnpm: { overrides: {} } }, yaml)).toEqual(yaml)
    expect(effectiveOverrides({ resolutions: { b: "2.0.0" } }, yaml).map((override) => override.key)).toEqual(["b"])
  })
})

const override = (key: string, spec: string) => ({ key, name: overriddenName(key), spec })

describe("spec.installedSpec", () => {
  it("an override of the package everywhere replaces the declared spec; a matching selector before the plain key, as pnpm", () => {
    expect(installedSpec([], "x", "1.0.0")).toBe("1.0.0")
    expect(installedSpec([override("x", "2.0.0")], "x", "1.0.0")).toBe("2.0.0")
    expect(installedSpec([override("x@1", "3.0.0")], "x", "1.0.0")).toBe("3.0.0")
    expect(installedSpec([override("x@1", "3.0.0"), override("x", "2.0.0")], "x", "1.0.0")).toBe("3.0.0")
    expect(installedSpec([override("x@>=1.0.0 <2", "3.0.0")], "x", "1.0.0")).toBe("3.0.0")
  })

  it("a selector the declared spec doesn't match doesn't apply, as pnpm skips it; nor does one beside a git spec", () => {
    expect(installedSpec([override("x@0.0.9", "0.0.9")], "x", "0.1.0")).toBe("0.1.0")
    expect(installedSpec([override("x@^0.2.0", "0.2.0"), override("x", "2.0.0")], "x", "0.1.0")).toBe("2.0.0")
    const git = `${GIT}#v0.1.0&path:packages/rules`
    expect(installedSpec([override("x@0.0.9", "0.0.9"), override("x@^0.1.0", "0.0.8")], "x", git)).toBe(git)
    expect(installedSpec([override(`x@${git}`, "0.0.7")], "x", git)).toBe("0.0.7")
  })

  it("an override under a parent, or of another package, doesn't; $name keeps the declared spec; - removes it", () => {
    expect(installedSpec([override("p>x", "2.0.0"), override("y", "2.0.0")], "x", "1.0.0")).toBe("1.0.0")
    expect(installedSpec([override("x", "$x")], "x", "1.0.0")).toBe("1.0.0")
    expect(installedSpec([override("x", "-")], "x", "1.0.0")).toBeUndefined()
  })
})

/** Whether an override of x with this selector applies to x declared at that spec. */
const applies = (declared: string, selector: string) =>
  installedSpec([override(`x@${selector}`, "9.9.9")], "x", declared) === "9.9.9"

describe("spec.installedSpec: semver selectors", () => {
  it("a selector applies to an exact declared version that lies in its range", () => {
    const matching = ["1.2.3", "=1.2.3", "v1.2.3", "^1.0.0", "^1.2", "~1.2.0", "~1.2", "1.x", "1.2.x", "1", "*", "x", ">=1.2.3"]
    const more = [">1.2.2", "<1.3", "<=1.2", "1.0.0 - 1.2.3", "1 - 2", ">=1 <2", "^2 || ^1", ">= 1.2.0 < 1.3.0"]
    expect([...matching, ...more].filter((selector) => !applies("1.2.3", selector))).toEqual([])
  })

  it("and not to one outside it, nor when the selector isn't a valid range", () => {
    const outside = ["1.2.4", "^1.2.4", "~1.1", "2.x", ">1.2.3", "<1.2.3", "<1.2", "<=1.1", "1.3.0 - 2", "^0.1.0", ">*"]
    const invalid = ["not-a-range", ">=", "1.2.3.4"]
    expect([...outside, ...invalid].filter((selector) => applies("1.2.3", selector))).toEqual([])
  })

  it("carets below 1.0.0 move only the leftmost non-zero part", () => {
    expect([applies("0.1.5", "^0.1.0"), applies("0.1.5", "^0.2.0"), applies("0.1.5", "^0.0"), applies("0.1.5", "^0")])
      .toEqual([true, false, false, true])
    expect([applies("0.0.3", "^0.0.3"), applies("0.0.4", "^0.0.3")]).toEqual([true, false])
  })
})
