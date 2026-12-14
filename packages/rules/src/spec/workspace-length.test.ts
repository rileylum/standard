import { afterEach, describe, expect, it, vi } from "@effect/vitest"
import { Parser } from "yaml"
import { workspace } from "./index.ts"

/**
 * The two things that bound what reading a file costs, whatever it holds: past 1 000 000 characters it is refused
 * before it is parsed, and the parser's errors, up to one for every character, carry no stack trace. The time that
 * files full of errors take is in workspace-speed.test.ts.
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
