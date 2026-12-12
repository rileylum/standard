import { describe, expect, it } from "@effect/vitest"
import { workspace } from "./index.ts"

const GIT = "git+ssh://git@example.com/org/standard.git"

/** The workspace read from these lines. */
const read = (...lines: ReadonlyArray<string>) => workspace(lines.join("\n"))

/** The unreadable parts of a pnpm-workspace.yaml made of these lines: line, scope and reason. */
const unreadableAt = (...lines: ReadonlyArray<string>) =>
  read(...lines).unreadable.map((entry) => [entry.line, entry.scope, entry.reason])

/** The overrides read from these lines, as [key, spec, line]. */
const overridesAt = (...lines: ReadonlyArray<string>) =>
  read(...lines).overrides.map((override) => [override.key, override.spec, override.line])

/** The unreadable parts of a pnpm-workspace.yaml made of these lines: line, scope and kind. */
const kindsAt = (...lines: ReadonlyArray<string>) =>
  read(...lines).unreadable.map((entry) => [entry.line, entry.scope, entry.kind])

const NOTHING = { packages: [], overrides: [], unreadable: [] }

describe("spec.workspace: packages:", () => {
  it("a flow list over several lines, with a comment inside, is read at each glob's line", () => {
    expect(read("packages: [", "  apps/*", "]")).toEqual({ packages: [{ glob: "apps/*", line: 2 }], overrides: [], unreadable: [] })
    expect(read("packages: [apps/* # c", "]").packages).toEqual([{ glob: "apps/*", line: 1 }])
    expect(read("packages: [", "  # the apps", "  apps/*", "]").packages).toEqual([{ glob: "apps/*", line: 3 }])
  })

  it("quoted entries, a block list, and an aliased list at the anchored list's lines", () => {
    expect(read(`packages: ["apps/*", 'protocol']`).packages).toEqual([
      { glob: "apps/*", line: 1 },
      { glob: "protocol", line: 1 }
    ])
    expect(read("packages:", "  # the apps", "  - apps/* # inline", "  - 'libs/*'").packages).toEqual([
      { glob: "apps/*", line: 3 },
      { glob: "libs/*", line: 4 }
    ])
    expect(read("base: &b", "  - apps/*", "packages: *b").packages).toEqual([{ glob: "apps/*", line: 2 }])
  })

  it("an empty packages: (no value, null or \"\") is absent, as pnpm reads it", () => {
    expect(read("packages:")).toEqual(NOTHING)
    expect(read("packages: null")).toEqual(NOTHING)
    expect(read(`packages: ""`)).toEqual(NOTHING)
  })

  it("packages: false or 0 isn't a list of globs, as pnpm refuses it: unreadable at the key, and overrides are still read", () => {
    for (const value of ["false", "0"]) {
      expect(read("# root", `packages: ${value}`, "overrides:", "  left-pad: ^1.0.0")).toEqual({
        packages: [],
        overrides: [{ key: "left-pad", name: "left-pad", spec: "^1.0.0", line: 4 }],
        unreadable: [
          { line: 2, text: `packages: ${value}`, scope: "packages", reason: "packages: isn't a list of globs", kind: "not-globs" }
        ]
      })
    }
  })

  it("packages: that isn't a list is unreadable at the key's line; overrides are still read", () => {
    expect(read("packages: apps/*")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [
        { line: 1, text: "packages: apps/*", scope: "packages", reason: "packages: isn't a list of globs", kind: "not-globs" }
      ]
    })
    expect(overridesAt("packages: apps/*", "overrides:", "  left-pad: ^1.0.0")).toEqual([["left-pad", "^1.0.0", 3]])
  })

  it("a packages: entry that isn't a non-empty string is unreadable at its own line, and no glob is read", () => {
    const reason = "this packages: entry isn't a glob string"
    expect(read("packages:", "  - apps/*", "  -", "  - libs/*")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [{ line: 3, text: "-", scope: "packages", reason, kind: "not-a-glob" }]
    })
    expect(unreadableAt("packages:", "  - apps/*", "  - ''")).toEqual([[3, "packages", reason]])
    expect(unreadableAt("# root", "packages:", "  - [a]")).toEqual([[3, "packages", reason]])
    // Every bad entry, an aliased one where the list names it.
    expect(unreadableAt("v: &v 5", "packages: [", "  *v,", "  apps/*,", "  true", "]")).toEqual([
      [3, "packages", reason],
      [5, "packages", reason]
    ])
    expect(overridesAt("packages: [5]", "overrides:", "  left-pad: ^1.0.0")).toEqual([["left-pad", "^1.0.0", 3]])
  })
})

describe("spec.workspace: overrides:", () => {
  it("reads plain and quoted keys and values, comments, line numbers", () => {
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
    expect(workspace(text)).toEqual({
      packages: [{ glob: "packages/*", line: 2 }],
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

  it("no overrides key, an empty one, or an empty flow mapping, is no overrides; CRLF line ends read the same", () => {
    expect(workspace("packages:\n  - a\n").overrides).toEqual([])
    expect(read("overrides:")).toEqual(NOTHING)
    expect(workspace("overrides: {} # none yet\n")).toEqual(NOTHING)
    expect(workspace("overrides:\r\n  foo: 1.2.3\r\n").overrides).toEqual([{ key: "foo", name: "foo", spec: "1.2.3", line: 2 }])
  })

  it("a falsy overrides: is absent, as packages: and pnpm read it", () => {
    expect(read(`overrides: ""`)).toEqual(NOTHING)
    expect(read("overrides: false")).toEqual(NOTHING)
    expect(read("overrides: .nan")).toEqual(NOTHING)
  })

  it("a lone CR ends a line, as pnpm reads it, so lines stay aligned", () => {
    expect(workspace("packages:\r  - apps/*\roverrides:\r  foo: 1.2.3\r")).toEqual({
      packages: [{ glob: "apps/*", line: 2 }],
      overrides: [{ key: "foo", name: "foo", spec: "1.2.3", line: 4 }],
      unreadable: []
    })
  })

})

describe("spec.workspace: overrides: in flow style, with anchors, aliases and merge keys", () => {
  it("flow style, anchors, aliases and merge keys are read, a merged override at its line in the anchored mapping", () => {
    expect(overridesAt("overrides: {foo: 1.2.3}")).toEqual([["foo", "1.2.3", 1]])
    expect(overridesAt("defaults: &d", "  foo: 1.2.3", "overrides:", "  <<: *d", "  bar: 2.0.0")).toEqual([
      ["foo", "1.2.3", 2],
      ["bar", "2.0.0", 5]
    ])
    expect(overridesAt("v: &pin 1.0.0", "overrides:", "  baz: *pin", "  qux: &q 2.0.0")).toEqual([
      ["baz", "1.0.0", 3],
      ["qux", "2.0.0", 4]
    ])
  })

  it("a merge key's overrides keep the place of the <<: an own key before it stays first, and wins", () => {
    const text = [
      "r: &r",
      `  "@standard/rules@<0.3.5": 0.3.2`,
      "  left-pad: 1.0.0",
      "overrides:",
      `  "@standard/rules@>=0.3.0": 0.3.7`,
      "  left-pad: 2.0.0",
      "  <<: *r"
    ]
    expect(overridesAt(...text)).toEqual([
      ["@standard/rules@>=0.3.0", "0.3.7", 5],
      ["left-pad", "2.0.0", 6],
      ["@standard/rules@<0.3.5", "0.3.2", 2]
    ])
  })

  it("a key written in the mapping wins over a merged one, and an earlier merged mapping over a later one", () => {
    const text = ["a: &a", "  x: 1.0.0", "  y: 1.0.0", "b: &b", "  y: 2.0.0", "  z: 2.0.0", "overrides:", "  <<: [*a, *b]", "  x: 3.0.0"]
    expect(overridesAt(...text)).toEqual([
      ["x", "3.0.0", 9],
      ["y", "1.0.0", 3],
      ["z", "2.0.0", 6]
    ])
  })

  it("an override whose value isn't a string, or overrides: that isn't a mapping, is an unreadable entry", () => {
    expect(read("overrides:", "  foo: 1")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [{ line: 2, text: "foo: 1", scope: "entry" }]
    })
    expect(unreadableAt("overrides: [foo]")).toEqual([[1, "entry", undefined]])
    expect(unreadableAt("overrides:", "- effect")).toEqual([[1, "entry", undefined]])
    const read2 = read("overrides:", "  foo:", "    bar: 1.0.0", "  nil:", "  yes: true", "  ok: 1.0.0")
    expect(read2.overrides.map((override) => override.key)).toEqual(["ok"])
    expect(read2.unreadable.map((entry) => [entry.line, entry.scope])).toEqual([[2, "entry"], [4, "entry"], [5, "entry"]])
  })

  it("each override key that isn't a name is its own unreadable entry", () => {
    expect(read("overrides:", "  ? [a]", "  : 1.0.0", "  ? {b: c}", "  : 2.0.0", "  ok: 1.0.0")).toEqual({
      packages: [],
      overrides: [{ key: "ok", name: "ok", spec: "1.0.0", line: 6 }],
      unreadable: [
        { line: 2, text: "? [a]", scope: "entry" },
        { line: 4, text: "? {b: c}", scope: "entry" }
      ]
    })
  })

  it("a literal block value is read with its newline; a lone - or a bad escape is invalid YAML", () => {
    expect(overridesAt("overrides:", "  qux: |", "    1.0.0")).toEqual([["qux", "1.0.0\n", 2]])
    expect(kindsAt("overrides:", "  dash: -")).toEqual([[2, "document", "parse"]])
    expect(kindsAt("overrides:", String.raw`  bad: "\q"`)).toEqual([[2, "document", "parse"]])
  })
})

describe("spec.workspace: a document it can't read", () => {
  it("a duplicate key or a second document is unreadable at its line, and nothing else is read", () => {
    expect(read("packages: []", "packages: []")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [{ line: 2, text: "packages: []", scope: "document", reason: "Map keys must be unique", kind: "duplicate-key" }]
    })
    expect(unreadableAt("packages: []", "---", "overrides: {}")).toEqual([[2, "document", "a second document starts here"]])
    expect(unreadableAt("overrides:", "  a: 1.0.0", "overrides:", "  effect: 3.22.6")).toEqual([[3, "document", "Map keys must be unique"]])
    expect(kindsAt("packages: []", "---", "overrides: {}")).toEqual([[2, "document", "second-document"]])
  })

  it("two keys with the same text (1 and \"1\") are a duplicate key, though the yaml package tells them apart", () => {
    expect(read("overrides:", `  "1": ^1.0.0`, "  1: 1.0.0")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [{ line: 3, text: "1: 1.0.0", scope: "document", reason: "Map keys must be unique", kind: "duplicate-key" }]
    })
    expect(kindsAt(`"true": [a]`, "true: [b]")).toEqual([[2, "document", "duplicate-key"]])
  })

  it("a top-level key that isn't a name is the whole document unreadable at its line", () => {
    expect(read("packages: [a]", "? [overrides]", ": { left-pad: ^1.0.0 }")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [
        {
          line: 2,
          text: "? [overrides]",
          scope: "document",
          reason: "a key here isn't a name (it is a list or a mapping)",
          kind: "unnamed-key"
        }
      ]
    })
  })

  it("invalid YAML at the parser's line, with its text", () => {
    const unclosed = read("packages: [", "  apps/*")
    expect(unclosed.unreadable.map((entry) => [entry.line, entry.scope, entry.kind])).toEqual([[2, "document", "parse"]])
    expect(unclosed.unreadable[0]?.reason).toBeTypeOf("string")
    expect(unreadableAt("overrides:", "  @s/x: 1.0.0")).toEqual([[2, "document", "Plain value cannot start with reserved character @"]])
  })

  it("YAML that isn't valid is refused at its line, though pnpm's looser parser lets these pass", () => {
    // A flow list's lines indented with a tab, or not at all; and a comment with no space before its #.
    expect(kindsAt("packages: [", "\tapps/*", "]")).toEqual([[2, "document", "parse"]])
    expect(kindsAt("packages: [", "apps/*", "]")).toEqual([[2, "document", "parse"]])
    expect(kindsAt("packages: [apps/*]# note")).toEqual([[1, "document", "parse"]])
  })

  it("a top level that isn't a mapping", () => {
    expect(read("- apps/*")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [{ line: 1, text: "- apps/*", scope: "document", reason: "the top level isn't a mapping", kind: "not-mapping" }]
    })
  })
})

/** Lists that each hold the one before ten times, so each takes over ten times the alias resolutions of the one before. */
const nested = (lists: number) =>
  Array.from({ length: lists }, (_, n) => `l${n + 1}: &l${n + 1} [${Array.from({ length: 10 }, () => `*l${n}`).join(", ")}]`)

describe("spec.workspace: aliases and merge keys it can't follow", () => {
  it("an alias that names no anchor before it is invalid YAML, at the alias's line", () => {
    expect(unreadableAt("packages: [a]", "overrides: *nope")).toEqual([
      [2, "document", "Unresolved alias (the anchor must be set before the alias): nope"]
    ])
    expect(kindsAt("packages: [a]", "overrides: *nope")).toEqual([[2, "document", "parse"]])
    expect(kindsAt("a: 1.0.0", "overrides: *later", "later: &later {}")).toEqual([[2, "document", "parse"]])
  })

  it("a merge key that brings in anything but mappings is invalid YAML, at its line, as pnpm refuses it", () => {
    expect(read("overrides:", "  a: 1.0.0", "  <<: foo")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [
        { line: 3, text: "<<: foo", scope: "document", reason: "Merge sources must be maps or map aliases", kind: "parse" }
      ]
    })
    expect(kindsAt("overrides:", "  <<:", "  a: 1.0.0")).toEqual([[2, "document", "parse"]])
    expect(kindsAt("overrides:", "  a: 1.0.0", "  <<: [", "    { b: 1.0.0 },", "    foo", "  ]")).toEqual([[3, "document", "parse"]])
    expect(kindsAt("v: &v 1.0.0", "catalog:", "  <<: *v")).toEqual([[3, "document", "parse"]])
  })

  it("101 aliases under a key check doesn't read are followed; more than 10 000 resolutions are not", () => {
    const many = Array.from({ length: 101 }, (_, n) => `  p${n}: *v`)
    expect(read("packages: [apps/*]", "v: &v 1.0.0", "catalog:", ...many)).toEqual({
      packages: [{ glob: "apps/*", line: 1 }],
      overrides: [],
      unreadable: []
    })
    expect(read("l0: &l0 [x]", ...nested(3), "packages: *l0").unreadable).toEqual([])
    // l1 to l4 take 10, 110, 1110 and 11 110, so one in l4 is the first past the limit.
    expect(read("l0: &l0 [x]", ...nested(5), "packages: *l0")).toEqual({
      packages: [],
      overrides: [],
      unreadable: [
        {
          line: 5,
          text: "l4: &l4 [*l3, *l3, *l3, *l3, *l3, *l3, *l3, *l3, *l3, *l3]",
          scope: "document",
          reason: "its aliases and merge keys take more than 10 000 resolutions",
          kind: "alias-limit"
        }
      ]
    })
    // Only the limit is the limit: an ordered map with one aliased key twice is invalid YAML, as pnpm refuses it.
    expect(kindsAt("x: &x a", "y: !!omap [*x : 1, *x : 2]")).toEqual([[1, "document", "parse"]])
  })

  it("a mapping merged into itself, or into one of its values, never ends: past the limit, at the merge key's line", () => {
    expect(unreadableAt("a: &x", "  <<: *x", "  b: 1.0.0")).toEqual([
      [2, "document", "its aliases and merge keys take more than 10 000 resolutions"]
    ])
    expect(kindsAt("a: &x", "  <<: *x", "  b: 1.0.0")).toEqual([[2, "document", "alias-limit"]])
    expect(kindsAt("a: &x", "  b:", "    <<: [*x]")).toEqual([[3, "document", "alias-limit"]])
  })
})

/** A block list of the item so many times, one per line. */
const listOf = (count: number, item: string) => Array.from({ length: count }, () => `  - ${item}`)

/** The inside of a flow list of the item so many times. */
const times = (count: number, item: string) => Array.from({ length: count }, () => item).join(", ")

/** So many aliases to an empty mapping, from line 4. */
const emptyRefs = (aliases: number) => ["packages: [apps/*]", "x-empty: &e {}", "x-refs:", ...listOf(aliases, "*e")]

/** So many aliases, from line 4, to a list that holds aliases to an empty mapping itself. */
const emptyLists = (inside: number, aliases: number) => [
  "x-empty: &e {}",
  `x-list: &l [${times(inside, "*e")}]`,
  "x-refs:",
  ...listOf(aliases, "*l")
]

/**
 * Reads these lines, which has to take well under a second. The rows cover aliases to an empty mapping, aliases to a
 * list of those, and a mapping that many merge keys bring in; an anchor used again inside its own node, hundreds deep,
 * can take seconds. It counts this thread's CPU time (process.threadCpuUsage, which needs Node 23.9 or later), so a
 * busy machine, where a test waits for a core, doesn't fail it.
 */
const readAtOnce = (...lines: ReadonlyArray<string>) => {
  const start = process.threadCpuUsage()
  const found = read(...lines)
  const { system, user } = process.threadCpuUsage(start)
  expect((user + system) / 1000).toBeLessThan(500)
  return found
}

describe("spec.workspace: what counts towards the alias limit, and how fast it is said", () => {
  it("10 001 aliases to an empty mapping are past the limit, at the last one, and said at once; 10 000 aren't", () => {
    expect(readAtOnce(...emptyRefs(10_001)).unreadable).toEqual([
      {
        line: 10_004,
        text: "- *e",
        scope: "document",
        reason: "its aliases and merge keys take more than 10 000 resolutions",
        kind: "alias-limit"
      }
    ])
    expect(readAtOnce(...emptyRefs(10_000))).toEqual({ packages: [{ glob: "apps/*", line: 1 }], overrides: [], unreadable: [] })
  })

  it("aliases to an empty mapping multiply like any other: a list of 98 is followed 100 times, not 101", () => {
    // 98 in the list, and 99 each time it is named: 9 998, then 10 097.
    expect(kindsAt(...emptyLists(98, 100))).toEqual([])
    expect(kindsAt(...emptyLists(98, 101))).toEqual([[104, "document", "alias-limit"]])
    // 800, then 801 each time, so the 12th. These 6 KB took the yaml package's count a minute.
    expect(readAtOnce(...emptyLists(800, 800)).unreadable.map((entry) => [entry.line, entry.kind])).toEqual([[15, "alias-limit"]])
  })

  it("a merge key that names a list counts the list's entries: 4 999 are brought in twice, not three times", () => {
    const list = `x-list: &l [${times(4999, "{}")}]`
    expect(kindsAt(list, "x-maps:", ...listOf(2, "<<: *l"))).toEqual([])
    // The third is past the limit, and the fourth isn't followed: the limit is the problem, not what the fourth brings in.
    expect(kindsAt(list, "x-maps:", ...listOf(4, "<<: *l"))).toEqual([[5, "document", "alias-limit"]])
    // Named anywhere else, the list is one alias like any other.
    expect(kindsAt(list, `x-refs: [${times(3, "*l")}]`)).toEqual([])
  })

  it("mappings that each merge the one before are read, as pnpm reads them: 20 take 210 resolutions", () => {
    const chain = Array.from({ length: 20 }, (_, n) => `m${n}: &m${n} { ${n === 0 ? "" : `<<: *m${n - 1}, `}k${n}: 1.0.${n} }`)
    const { overrides, unreadable } = read(...chain, "overrides:", "  <<: *m19")
    expect(unreadable).toEqual([])
    expect(overrides.map((override) => [override.key, override.line])).toEqual(chain.map((_, n) => [`k${n}`, n + 1]))
  })

  it("a mapping that many merge keys bring in is worked out once, whatever it merges itself", () => {
    const base = `x-base: &b { <<: [${times(6000, "{}")}], foo: 1.0.0 }`
    expect(readAtOnce(base, `overrides: { <<: [${times(6000, "*b")}] }`)).toEqual({
      packages: [],
      overrides: [{ key: "foo", name: "foo", spec: "1.0.0", line: 1 }],
      unreadable: []
    })
  })
})

describe("spec.workspace: what pnpm reads besides block style", () => {
  it("a flow document, an indented one, an escaped key, a top-level merge key, markers and a BOM", () => {
    expect(overridesAt("{ overrides: { effect: 3.22.6 } }")).toEqual([["effect", "3.22.6", 1]])
    expect(overridesAt("# workspace", "  packages:", "    - a", "  overrides:", "    effect: 3.22.6")).toEqual([["effect", "3.22.6", 5]])
    expect(overridesAt(String.raw`"\x6fverrides":`, "  effect: 3.22.6")).toEqual([["effect", "3.22.6", 2]])
    expect(overridesAt("packages:", "  - a", "<<: { overrides: { effect: 3.22.6 } }")).toEqual([["effect", "3.22.6", 3]])
    const text = ["﻿%YAML 1.2", "---", "packages:", "- packages/*", '"overrides":', "  foo: 1.0.0", "..."].join("\n")
    expect(workspace(text)).toEqual({
      packages: [{ glob: "packages/*", line: 4 }],
      overrides: [{ key: "foo", name: "foo", spec: "1.0.0", line: 6 }],
      unreadable: []
    })
  })

  it("an empty file, or one of comments only, holds nothing", () => {
    expect(workspace("")).toEqual(NOTHING)
    expect(workspace("# nothing yet\n")).toEqual(NOTHING)
  })
})
