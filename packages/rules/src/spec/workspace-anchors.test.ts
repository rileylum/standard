import { describe, expect, it } from "@effect/vitest"
import { isAlias, isCollection, isPair, isScalar, isSeq, parseDocument, visit } from "yaml"
import type { Document, Node, Pair } from "yaml"
import { workspace } from "./index.ts"
import { aliasTargets } from "./testing/index.ts"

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

/** One anchor used again at three depths, with aliases between; each x-m holds what the anchor names there. */
const INTERLEAVED = [
  "x-a: &v",
  "  k1: 1.0.0",
  "  x-b: &v",
  "    k2: 2.0.0",
  "    x-c: &v {k3: 3.0.0}",
  "    x-m1: &m1 {<<: *v}",
  "    x-d: &v {k4: 4.0.0}",
  "    x-m2: &m2 {<<: *v}",
  "  x-m3: &m3 {<<: *v, k5: 5.0.0}",
  "  x-e: &v {k6: 6.0.0}",
  "  x-m4: &m4 {<<: *v}",
  "x-m5: &m5 {<<: *v}",
  "overrides:",
  "  <<: [*m1, *m2, *m4, *m3, *m5]"
]

/** An anchored node opens, or closes and so has its anchor back. */
interface Event {
  readonly at: number
  readonly opens: boolean
  readonly anchor: string
  readonly start: number
}

/** The tokens written before a node: its tag and anchor, and the marks and space around them. */
const tokensBefore = (key: number | "key" | "value" | null, parent: Document | Node | Pair | undefined) => {
  if (isPair(parent)) {
    return parent.srcToken?.[key === "key" ? "start" : "sep"] ?? []
  }
  const list = isSeq(parent) ? parent.srcToken : undefined
  return list !== undefined && "items" in list ? list.items[Number(key)]?.start ?? [] : []
}

const rangeOf = (node: Node) => {
  const [start, end] = node.range ?? [0, 0]
  return { start, end }
}

/**
 * What each alias names by pnpm's rule, worked out from where nodes start and end alone: an anchor is set when its node
 * opens, and again when it closes unless its tag is a lone "!" (with no %TAG line to give that a meaning), and an alias names the node that set it last. At one
 * offset, nodes close before others open, the inner ones first.
 */
const targetsByRule = (text: string): ReadonlyArray<number | undefined> => {
  const opened: Array<Event> = []
  const closed: Array<Event> = []
  const aliases: Array<{ readonly at: number; readonly anchor: string }> = []
  const tagged = text.startsWith("%TAG ! ")
  visit(parseDocument(text, { keepSourceTokens: true }), (key, node, path) => {
    if (isAlias(node)) {
      aliases.push({ at: rangeOf(node).start, anchor: node.source })
    } else if ((isScalar(node) || isCollection(node)) && node.anchor !== undefined) {
      const { start, end } = rangeOf(node)
      opened.push({ at: start, opens: true, anchor: node.anchor, start })
      const keepsInner = tokensBefore(key, path.at(-1)).some(({ source, type }) => type === "tag" && source === "!")
      if (tagged || !keepsInner) {
        closed.unshift({ at: end, opens: false, anchor: node.anchor, start })
      }
    }
  })
  const events = [...closed, ...opened].toSorted((a, b) => a.at - b.at || Number(a.opens) - Number(b.opens))
  return aliases.map(({ anchor, at }) => events.findLast((event) => event.anchor === anchor && event.at <= at)?.start)
}

/** A document of nested mappings and lists with two anchors used again and again, and aliases to them; the same for a seed. */
const generated = (seed: number): string => {
  let state = seed
  const below = (limit: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return Math.floor((state / 2 ** 32) * limit)
  }
  const pick = (...choices: ReadonlyArray<string>) => choices[below(choices.length)] ?? ""
  const props = () => pick("", "&v ", "&v ", "&w ", "! &v ", "&v ! ", "!!map &v ")
  const flow = (depth: number): string => {
    const kind = depth > 5 ? below(2) : below(5)
    if (kind < 2) {
      return pick("*v", "*w", "*v", "&v 1", "&w 2", "! &v 3", "4")
    }
    const items = Array.from({ length: 1 + below(3) }, () => flow(depth + 1))
    return kind === 2
      ? `${props().replace("!!map ", "")}[${items.join(", ")}]`
      : `${props()}{${items.map((item, n) => `k${n}: ${item}`).join(", ")}}`
  }
  const block = (depth: number): string =>
    Array.from({ length: 1 + below(4) }, (_, n) => {
      const key = `${"  ".repeat(depth)}${pick("", "", "&w ")}k${n}:`
      return depth < 3 && below(2) === 0 ? `${key} ${props()}\n${block(depth + 1)}` : `${key} ${flow(depth)}`
    }).join("\n")
  return `${pick("", "", "", "%TAG ! tag:yaml.org,2002:map\n---\n")}${block(0)}\n`
}

describe("spec.workspace: an anchor used again at several depths, with aliases between", () => {
  it("each alias names what pnpm's parser has it name", () => {
    const { overrides, unreadable } = workspace(INTERLEAVED.join("\n"))
    expect(overrides.map(({ key, line, spec }) => [key, spec, line])).toEqual([
      ["k3", "3.0.0", 5],
      ["k4", "4.0.0", 7],
      ["k6", "6.0.0", 10],
      ["k2", "2.0.0", 4],
      ["k5", "5.0.0", 9],
      ["k1", "1.0.0", 2]
    ])
    expect(unreadable.map(({ line, scope }) => [line, scope])).toEqual([5, 6, 7, 8, 3, 9, 10, 11].map((line) => [line, "entry"]))
    expect(aliasTargets(INTERLEAVED.join("\n"))).toEqual(targetsByRule(INTERLEAVED.join("\n")))
  })

  it("in 200 generated documents, each alias names the node that set its anchor last", () => {
    let aliases = 0
    for (let seed = 1; seed <= 200; seed += 1) {
      const text = generated(seed)
      expect(parseDocument(text).errors, text).toEqual([])
      const targets = targetsByRule(text)
      expect(aliasTargets(text), `seed ${seed}:\n${text}`).toEqual(targets)
      aliases += targets.filter((target) => target !== undefined).length
    }
    // The documents do hold aliases that name something.
    expect(aliases).toBeGreaterThan(1000)
  })
})
