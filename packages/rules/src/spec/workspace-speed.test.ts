import { describe, expect, it } from "@effect/vitest"
import { parseDocument } from "yaml"
import { workspace } from "./index.ts"

/** The workspace read from these lines. */
const read = (...lines: ReadonlyArray<string>) => workspace(lines.join("\n"))

/** The unreadable parts of a pnpm-workspace.yaml made of these lines: line, scope and kind. */
const kindsAt = (...lines: ReadonlyArray<string>) =>
  read(...lines).unreadable.map((entry) => [entry.line, entry.scope, entry.kind])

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

/** Reads these lines, and how many ms of this thread's CPU time that took (Node 23.9 or later). */
const timed = (lines: ReadonlyArray<string>) => {
  const start = process.threadCpuUsage()
  const found = read(...lines)
  const { system, user } = process.threadCpuUsage(start)
  return { found, took: (user + system) / 1000 }
}

/**
 * Reads these lines, which has to take under 1 000 ms of CPU, whatever their shape. CPU time leaves out waiting for a
 * core, and the faster of two reads counts, since the first can pay for compiling the code and growing the heap. This
 * file runs by itself (pnpm test:speed, and after the real tests in pnpm test:real), with no other test's thread on its
 * core. The rows that catch the reader of 0.4.0, whose cost grew with the square of the file, are over the budget on it:
 * 17 000 keys, the chain of merges, 20 000 anchors, one mapping merged 9 900 times and the anchor used again 700 deep,
 * the smallest at about 1 277 ms. This reader takes about 470 to 530 ms for any of them, so a reader up to about 1.9
 * times slower than this one would still pass.
 */
const readAtOnce = (...lines: ReadonlyArray<string>) => {
  const [first, second] = [timed(lines), timed(lines)]
  expect(Math.min(first.took, second.took)).toBeLessThan(1000)
  return second.found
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

/** One line for each number under count. */
const linesOf = (count: number, line: (n: number) => string) => Array.from({ length: count }, (_, n) => line(n))

/** The inside, so many levels deep. */
const nest = (depth: number, [open, close]: readonly [string, string], inside: string) =>
  `${open.repeat(depth)}${inside}${close.repeat(depth)}`

const LIST = ["[", "]"] as const
const MAPPING = ["{a: ", "}"] as const

/** The line, kind and reason of each part that can't be read. */
const refusals = ({ unreadable }: ReturnType<typeof read>) => unreadable.map(({ kind, line, reason }) => [line, kind, reason])

/** The same, read at once. */
const refusedAtOnce = (...lines: ReadonlyArray<string>) => refusals(readAtOnce(...lines))

const NOTHING = { packages: [], overrides: [], unreadable: [] }

/** An anchor with a name so long, and so many aliases to it. */
const named = (length: number, aliases: number) => {
  const name = "n".repeat(length)
  return [`x: &${name} v`, "y:", ...listOf(aliases, `*${name}`)]
}

describe("spec.workspace: wide files are read at once", () => {
  const overrides = ["overrides:", ...linesOf(17_000, (n) => `  pkg-${n}: 1.0.0`)]

  it("17 000 keys in one mapping, and one of them written twice", () => {
    const found = readAtOnce(...overrides)
    expect([found.overrides.length, found.unreadable]).toEqual([17_000, []])
    expect(refusedAtOnce(...overrides, "  pkg-0: 1.0.0")).toEqual([[17_002, "duplicate-key", "Map keys must be unique"]])
  })

  it("12 000 mappings that each merge the one before are past the alias limit, at the 141st", () => {
    const chain = linesOf(12_000, (n) => `m${n + 1}: &m${n + 1}\n  <<: *m${n}\n  k${n}: 1`)
    expect(refusedAtOnce("m0: &m0 {a: 1}", ...chain)).toEqual([
      [423, "alias-limit", "its aliases and merge keys take more than 10 000 resolutions"]
    ])
  })

  it("20 000 anchors, and aliases to 5 000 of them", () => {
    const anchors = linesOf(20_000, (n) => `  k${n}: &n${n} v`)
    expect(readAtOnce("x:", ...anchors, "y:", ...linesOf(5000, (n) => `  - *n${n}`))).toEqual(NOTHING)
  })

  it("long anchor names, named many times", () => {
    expect(readAtOnce(...named(100_000, 8))).toEqual(NOTHING)
    expect(readAtOnce(...named(100, 1500))).toEqual(NOTHING)
    expect(readAtOnce(...named(100, 8000))).toEqual(NOTHING)
  })

  it("a flat flow list", () => {
    expect(readAtOnce(`x: [${"1,".repeat(99_999)}1]`)).toEqual(NOTHING)
  })
})

/** The refusal of a file nested too deep, on line 1. */
const TOO_DEEP = "1,parse,it is nested too deep to read"

/** Lists nested so deep. */
const textAt = (depth: number) => `x: ${nest(depth, LIST, "")}`

/** The last number that passes, between one that does and one that doesn't. */
const lastThat = (passes: (n: number) => boolean, [first, end]: readonly [number, number]) => {
  let [last, next] = [first, end]
  while (next - last > 1) {
    const n = Math.floor((last + next) / 2)
    if (passes(n)) {
      last = n
    } else {
      next = n
    }
  }
  return last
}

/** What run gives so many calls further down the stack, so with less of it left. */
const below = (calls: number, run: () => string): string => (calls === 0 ? run() : below(calls - 1, run))

describe("spec.workspace: deep files are read, or refused, at once", () => {
  it("an anchor used again inside its own node 700 deep, then named 9 900 times 700 deep", () => {
    expect(readAtOnce(`x: ${nest(700, ["&a [", "]"], "")}`, `y: ${nest(700, LIST, times(9900, "*a"))}`)).toEqual(NOTHING)
  })

  it("9 900 aliases to a plain anchor, 400 deep", () => {
    expect(readAtOnce("a: &a 1", `x: ${nest(400, LIST, times(9900, "*a"))}`)).toEqual(NOTHING)
  })

  it("25 000 small mappings, 900 lists or 700 mappings deep", () => {
    // Only a smoke row: the reader of 0.4.0 took about 900 ms for the lists, under the budget. Whether 900 deep is read
    // depends on how much stack is left, so it can be refused.
    const wide = "{a: 1},".repeat(25_000)
    expect(["", TOO_DEEP]).toContain(refusedAtOnce(`x: ${nest(900, LIST, wide)}`).join())
    expect(readAtOnce(`x: ${nest(700, MAPPING, `[${wide}]`)}`)).toEqual(NOTHING)
  })

  it("about 5 000 levels are too deep to read, in each style", () => {
    for (const text of [nest(5000, LIST, ""), nest(5000, MAPPING, "1"), `\n  ${"- ".repeat(5000)}1`]) {
      expect(refusedAtOnce(`x: ${text}`).map(([, ...why]) => why)).toEqual([["parse", "it is nested too deep to read"]])
    }
  })

  it("the deepest nesting the parser takes is read or refused, and never throws", () => {
    const parses = lastThat((depth) => parseDocument(textAt(depth)).errors.length === 0, [100, 5000])
    expect(["", TOO_DEEP]).toContain(refusedAtOnce(textAt(parses)).join())
  })

  it("780 lists are refused as too deep wherever the stack runs out, inside the value in them too", () => {
    // The parser gives that value its own error, with the engine's message. How deep it happens moves with the stack and
    // with how warm the code is, so the depth is fixed here and the stack left isn't: each round finds how far down the
    // stack the lists are still read, then reads them around there, a call further at a time. A !!binary value takes
    // more stack than the lists around it, so a few of those reads run out inside it.
    const text = `x: ${nest(780, LIST, "!!binary aGk=")}`
    const found = new Set<string>()
    const readsAt = (calls: number): "read" | "refused" | "overflow" => {
      try {
        const refusal = below(calls, () => refusals(read(text)).join())
        found.add(refusal)
        return refusal === "" ? "read" : "refused"
      } catch {
        // So many calls take the whole stack themselves.
        return "overflow"
      }
    }
    for (let round = 0; round < 6; round += 1) {
      // On a stack that holds these calls, the search may find no end, and the row then passes or fails whatever the
      // reader does. Every round checks, since warm code takes less stack: on 2 000 KB, only the first one overflows.
      expect(readsAt(20_000), "this row needs Node's default stack size, which 20 000 calls overflow").toBe("overflow")
      const last = lastThat((calls) => readsAt(calls) === "read", [0, 20_000])
      for (let calls = last - 10; calls < last + 10; calls += 1) {
        readsAt(calls)
      }
    }
    expect(found).toEqual(new Set(["", TOO_DEEP]))
  })
})

describe("spec.workspace: ordered maps past 10 000 entries in total are refused, at the tag", () => {
  const entries = linesOf(10_000, (n) => `  - k${n}: v`)
  const refusal = [[2, "parse", "its ordered maps (!!omap and !!pairs) have more than 10 000 entries in total"]]

  for (const tag of ["!!omap", "!!pairs"]) {
    it(`${tag}: 10 000 are read, 10 001 aren't, in YAML 1.2 and 1.1`, () => {
      expect(readAtOnce("a: 1", `x: ${tag}`, ...entries)).toEqual(NOTHING)
      expect(refusedAtOnce("a: 1", `x: ${tag}`, ...entries, "  - last: v")).toEqual(refusal)
      expect(refusedAtOnce("%YAML 1.1", "---", `x: ${tag}`, ...entries, "  - last: v").map(([line]) => line)).toEqual([3])
    })
  }

  it("six maps of 2 000 are refused, at the sixth, and five are read", () => {
    const maps = linesOf(6, (n) => [`x${n}: ${n % 2 === 0 ? "!!omap" : "!!pairs"}`, ...entries.slice(0, 2000)].join("\n"))
    expect(readAtOnce(...maps.slice(0, 5))).toEqual(NOTHING)
    expect(refusedAtOnce(...maps)).toEqual([[10_006, "parse", refusal[0]?.[2]]])
  })
})

/** A mapping of 6 000 keys, and so many mappings that each merge it, all merged into overrides:. */
const wrapped = (count: number) => [
  "b: &b",
  ...linesOf(6000, (n) => `  p${n}: 1.0.0`),
  ...linesOf(count, (n) => `w${n + 1}: &w${n + 1} {<<: *b}`),
  `overrides: {<<: [${linesOf(count, (n) => `*w${n + 1}`).join(", ")}]}`
]

describe("spec.workspace: merge keys that bring in many keys", () => {
  it("are read up to 1 000 000 keys, counted each time one is brought in: each mapping here takes 12 000", () => {
    const found = readAtOnce(...wrapped(80))
    expect([found.overrides.length, found.unreadable]).toEqual([6000, []])
    // 83 take 996 000, and the 84th's own merge key 6 000 more. It is on line 6 001 + 84.
    expect(refusedAtOnce(...wrapped(90))).toEqual([
      [6085, "alias-limit", "its merge keys bring in more than 1 000 000 keys"]
    ])
  })

  it("bring a mapping in once, however often they name it", () => {
    const base = ["b: &b", ...linesOf(10_000, (n) => `  p${n}: 1.0.0`)]
    const found = readAtOnce(...base, "overrides:", `  <<: [${times(9900, "*b")}]`)
    expect([found.overrides.length, found.unreadable]).toEqual([10_000, []])
  })
})

describe("spec.workspace: 1 000 000 characters, the most check parses, each of them an error", () => {
  const files = [
    { name: "]", text: `a: ${"]".repeat(999_997)}`, reason: "Unexpected flow-seq-end token in YAML stream: \"]\"" },
    { name: ", in a flow mapping", text: `a: {${",".repeat(999_995)}}`, reason: "Unexpected , in flow map" }
  ]

  // These come last in this file, not in one of their own: each read fills hundreds of megabytes, which slows whatever runs
  // beside it, and that took a row above over its budget. They take under 2 000 ms alone. With stack traces it was 4 000 to
  // 6 500, which can pass too, so workspace-length.test.ts is what shows there are none.
  for (const { name, reason, text } of files) {
    // The timeout is wall time, and two reads can take more than Vitest's 5 s of it.
    it(`${name}: gives the first one, in under 5 000 ms of CPU`, { timeout: 60_000 }, () => {
      expect(text).toHaveLength(1_000_000)
      const first = timed([text])
      // The faster of two reads counts, so there is a second only if the first is over.
      const faster = first.took < 5000 ? first : timed([text])
      expect(refusals(faster.found)).toEqual([[1, "parse", reason]])
      expect(faster.took).toBeLessThan(5000)
    })
  }
})
