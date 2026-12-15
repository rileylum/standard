import { NodeServices } from "@effect/platform-node"
import { afterEach, describe, expect, it, vi } from "@effect/vitest"
import { Effect } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Parser } from "yaml"
import { workspace } from "./index.ts"

/**
 * The three things that bound what reading a file costs, whatever it holds: past 1 000 000 characters it is refused
 * before it is parsed, as is one with more than 1 000 flow lists and mappings open, and the parser's errors, up to one for
 * every character, carry no stack trace. The time that files full of errors take is in workspace-speed.test.ts.
 */

/** Reads the text, and how many ms of this thread's CPU time that took (Node 23.9 or later). */
const timed = (text: string) => {
  const start = process.threadCpuUsage()
  const found = workspace(text)
  const { system, user } = process.threadCpuUsage(start)
  return { found, took: (user + system) / 1000 }
}

/** A valid file of so many characters: a packages: list, and a quoted value that one character, repeated, fills up. */
const valid = (length: number, fill = "a") => {
  const [start, end] = ["packages: [apps/*]\nx: \"", "\""]
  return `${start}${fill.repeat(length - start.length - end.length)}${end}`
}

const TOO_LONG = "it is longer than 1 000 000 characters"

describe("spec.workspace: a file's length", () => {
  it("1 000 000 characters are read; one more, and nothing is, with the reason on line 1", () => {
    expect(workspace(valid(1_000_000))).toEqual({ packages: [{ glob: "apps/*", line: 1 }], overrides: [], unreadable: [] })
    expect(workspace(valid(1_000_001))).toEqual({
      packages: [],
      overrides: [],
      unreadable: [{ line: 1, text: "packages: [apps/*]", scope: "document", reason: TOO_LONG, kind: "parse" }]
    })
  })

  it("is in UTF-16 code units, as the rule's doc says: an accented letter is one, though two bytes, and an emoji two", () => {
    expect(workspace(valid(1_000_000, "\u00E9")).unreadable).toEqual([])
    expect(workspace(`x: "${"\u{1F600}".repeat(500_000)}"`).unreadable.map(({ reason }) => reason)).toEqual([TOO_LONG])
  })

  it("4 000 000 characters, each an error to the parser, are refused at once", () => {
    const text = "]".repeat(4_000_000)
    const [first, second] = [timed(text), timed(text)]
    // Not the whole refusal, since its text is the line of 4 000 000 characters.
    expect(second.found.unreadable.map(({ kind, line, reason }) => [line, kind, reason])).toEqual([[1, "parse", TOO_LONG]])
    expect(Math.min(first.took, second.took)).toBeLessThan(50)
  })
})

const TOO_DEEP = "it is nested too deep to read"

/** The start of so many flow lists, each in the one before. */
const open = (count: number) => "[".repeat(count)

/** Lists and mappings by turns, nested so deep: each starts on a line of its own, from line 2, and the last ends them all. */
const nested = (depth: number) => {
  const levels = Array.from({ length: depth }, (_, n) => (n % 2 === 0 ? ["[", "]"] : ["{a:", "}"]))
  const ends = levels.map(([, end]) => end).reverse()
  return ["x:", ...levels.map(([start]) => `  ${start}`), `  1${ends.join("")}`].join("\n")
}

/** So many lines that each leave 100 flow lists open. */
const openLines = (count: number) => Array.from({ length: count }, (_, n) => `k${n}: ${open(100)}`).join("\n")

/** Whether the text was parsed, and the line, kind and reason of each part that can't be read. */
const attempt = (text: string) => {
  const parse = vi.spyOn(Parser.prototype, "parse")
  const found = workspace(text).unreadable.map(({ kind, line, reason }) => [line, kind, reason])
  const parsed = parse.mock.calls.length > 0
  parse.mockRestore()
  return { parsed, found }
}

/** What attempt gives for a text refused at this line for its depth, before it is parsed. */
const refusedOn = (line: number) => ({ parsed: false, found: [[line, "parse", TOO_DEEP]] })

/**
 * Reads two files of 1 000 000 characters, nearly all of them [, and prints each refusal: one that nests them all, and one
 * that leaves 100 open on each line.
 */
const READ_OPEN_LISTS = `
  const { workspace } = await import(process.argv[1])
  const lines = Array.from({ length: 9259 }, (_, n) => "k" + n + ": " + "[".repeat(100))
  for (const text of ["a: " + "[".repeat(999_997), lines.join("\\n")]) {
    console.log(workspace(text).unreadable.map(({ line, reason }) => line + ": " + reason).join())
  }
`

describe("spec.workspace: more than 1 000 flow lists and mappings open", () => {
  it("1 001 deep is refused at the bracket too many, before it is parsed; 1 000 deep is parsed", () => {
    expect(attempt(nested(1001))).toEqual(refusedOn(1002))
    // The parser may still run out of stack on it, at a depth that depends on where it runs.
    expect(attempt(nested(1000)).parsed).toBe(true)
  })

  it("2 002 side by side are read: each is closed before the next starts", () => {
    expect(attempt(`x: [${"[], {}, ".repeat(1001)}]`)).toEqual({ parsed: true, found: [] })
  })

  it("the refusal is of the whole file, with that line's text, whichever way its lines end", () => {
    const refusal = { line: 1003, text: "[", scope: "document", reason: TOO_DEEP, kind: "parse" }
    for (const end of ["\n", "\r\n", "\r"]) {
      const text = `packages: [apps/*]\n${nested(1001)}`.replaceAll("\n", end)
      expect(workspace(text)).toEqual({ packages: [], overrides: [], unreadable: [refusal] })
    }
  })

  it("a bracket in quotes, in a comment or in a block of text doesn't count", () => {
    for (const value of [`"${open(1001)}"`, `'${open(1001)}'`, `1 # ${open(1001)}`, `|\n  ${open(1001)}`]) {
      expect(workspace(`packages: [apps/*]\nx: ${value}`)).toEqual({
        packages: [{ glob: "apps/*", line: 1 }],
        overrides: [],
        unreadable: []
      })
    }
    // Nor does one that would close a list: the last [ on line 2 is the 1 001st open.
    for (const value of ["\"]\"", "']'", "1 # ]"]) {
      expect(attempt(`x: ${open(1000)} ${value}\n  , [`)).toEqual(refusedOn(2))
    }
  })

  it("a quote or a # that starts no quoted text or comment hides no bracket after it", () => {
    expect(attempt(`x: it's\ny: ${open(1001)}`)).toEqual(refusedOn(2))
    expect(attempt(`x: |\n  'tis\ny: ${open(1001)}`)).toEqual(refusedOn(3))
    expect(attempt(`x: [a#b, ${open(1000)}`)).toEqual(refusedOn(1))
    // Quoted text ends at a line that isn't indented, though its quote is closed further on.
    expect(attempt(`x: "a\ny: ${open(1001)}\nz: "`)).toEqual(refusedOn(2))
  })

  it("a list left open counts to the end of the file, though a line that isn't indented ends it", () => {
    expect(attempt(openLines(11))).toEqual(refusedOn(11))
    // A ] that closes nothing makes no room for another list.
    expect(attempt(`x: ${"]".repeat(1000)}\ny: ${open(1001)}`)).toEqual(refusedOn(2))
    // 1 000 open: the parser says what is wrong, at the first such line.
    expect(attempt(openLines(10))).toEqual({
      parsed: true,
      found: [[2, "parse", "Flow sequence in block collection must be sufficiently indented and end with a ]"]]
    })
  })

  it("1 000 000 characters, nearly all of them [, are refused at once", () => {
    for (const text of [`a: ${open(999_997)}`, openLines(9259)]) {
      const [first, second] = [timed(text), timed(text)]
      expect(second.found.unreadable.map(({ reason }) => reason)).toEqual([TOO_DEEP])
      expect(Math.min(first.took, second.took)).toBeLessThan(200)
    }
  })

  it.effect("and take little memory: a heap of 512 MB is enough, where the parser needs over 768 MB", () =>
    Effect.gen(function*() {
      // In a Node of its own, since one that runs out of memory ends there and then, and the test run with it.
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const reader = new URL("./index.ts", import.meta.url).href
      const args = ["--max-old-space-size=512", "--input-type=module", "-e", READ_OPEN_LISTS, reader]
      expect(yield* spawner.lines(ChildProcess.make(process.execPath, args))).toEqual([`1: ${TOO_DEEP}`, `11: ${TOO_DEEP}`])
    }).pipe(Effect.provide(NodeServices.layer)), 60_000)
})

describe("spec.workspace: Error.stackTraceLimit", () => {
  const before = Error.stackTraceLimit

  afterEach(() => {
    vi.restoreAllMocks()
    Error.stackTraceLimit = before
  })

  it("is as it was after a file is read, and after one too long to read", () => {
    Error.stackTraceLimit = 7
    expect(workspace("packages: [apps/*]").unreadable).toEqual([])
    expect(Error.stackTraceLimit).toBe(7)
    expect(workspace(valid(1_000_001)).unreadable).toHaveLength(1)
    expect(Error.stackTraceLimit).toBe(7)
  })

  it("is 0 while the parser runs, and as it was when the parser throws", () => {
    // No text makes the parser throw: it catches a stack overflow itself, and reports it as an error.
    const during: Array<number> = []
    vi.spyOn(Parser.prototype, "parse").mockImplementation(() => {
      during.push(Error.stackTraceLimit)
      throw new RangeError("Maximum call stack size exceeded")
    })
    Error.stackTraceLimit = 7
    expect(workspace("packages: [apps/*]").unreadable).toEqual([
      { line: 1, text: "packages: [apps/*]", scope: "document", reason: "it is nested too deep to read", kind: "parse" }
    ])
    expect([during, Error.stackTraceLimit]).toEqual([[0], 7])
  })
})
