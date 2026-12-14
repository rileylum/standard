import { Document, Lexer, parseDocument } from "yaml"
import type { CollectionTag, LineCounter } from "yaml"

/**
 * How the yaml package parses a pnpm-workspace.yaml for check: its options, its ordered maps held to a limit, its errors
 * without stack traces, and the files it isn't given, for the flow lists and mappings open in them. workspace.ts reads what
 * the document holds.
 */

/**
 * The flow lists and mappings ([…] and {…}) that may be open at once in a file check parses. The parser runs out of stack
 * at about 800 the way check runs it, so this refuses no valid file that check would read.
 */
const MAX_FLOW_DEPTH = 1000

/** What a bracket adds to how many flow lists and mappings are open. */
const BRACKETS: ReadonlyMap<string, number> = new Map([["[", 1], ["{", 1], ["]", -1], ["}", -1]])

/**
 * The line of the bracket that leaves more than MAX_FLOW_DEPTH flow lists and mappings open, if one does. The parser keeps
 * 1 KB or more for each, to the end of the file, before any of it is refused: 1 MB of [ took 1 GB, and 1 MB of keys that
 * each open 100 took 1.6 GB.
 *
 * One that is never closed counts to the end of the file. To the parser it ends, with an error, at the first line that isn't
 * indented enough, such as the next key, but it stays in memory. So a broken file can be refused here though nothing in it
 * is nested deep, and then not with the parser's error: 1 001 lines of kN: [a are too deep at the last one, where the parser
 * would say at line 2 that the list has no ]. No valid file leaves one open.
 *
 * The brackets are tokens of the parser's own lexer, so one in quotes, a comment or a block of text (| or >) doesn't count.
 * Where those start depends on all that comes before: a scan that looked for quotes itself would take the one in it's for
 * the start of quoted text, and miss every bracket after it.
 */
export const tooDeepAt = (text: string): number | undefined => {
  // Nearly every file has fewer brackets than that, and the lexer takes about 0.25 s for 1 000 000 characters.
  if ((text.match(/[[{]/gu)?.length ?? 0) <= MAX_FLOW_DEPTH) {
    return undefined
  }
  let [open, line] = [0, 1]
  for (const token of new Lexer().lex(text)) {
    open = Math.max(0, open + (BRACKETS.get(token) ?? 0))
    if (open > MAX_FLOW_DEPTH) {
      return line
    }
    line += token.split("\n").length - 1
  }
  return undefined
}

/**
 * The entries of a file's ordered maps (!!omap and !!pairs) taken together: the yaml package compares each key of an
 * !!omap with every one before it, so one map of 10 000 can take it over a second.
 */
const MAX_ORDERED_ENTRIES = 10_000

/** The reason a file past MAX_ORDERED_ENTRIES is refused. */
export const TOO_MANY_ORDERED = "its ordered maps (!!omap and !!pairs) have more than 10 000 entries in total"

/** The yaml package's tags for ordered maps (!!omap and !!pairs). */
const ORDERED_TAGS = Object.values(new Document().schema.knownTags).flatMap((tag) => (tag.collection === "seq" ? [tag] : []))

/**
 * Those tags for one file: they refuse the list that takes its ordered maps past MAX_ORDERED_ENTRIES, at its tag, before
 * its keys are compared.
 */
const orderedTags = (): ReadonlyArray<CollectionTag> => {
  let entries = 0
  return ORDERED_TAGS.map((tag) => ({
    ...tag,
    resolve: (list, onError, options) => {
      entries += list.items.length
      return entries > MAX_ORDERED_ENTRIES ? onError(TOO_MANY_ORDERED) : tag.resolve?.(list, onError, options)
    }
  }))
}

/**
 * Runs parse with Error.stackTraceLimit at 0, and puts it back, also when parse throws. The yaml package makes an Error for
 * each thing wrong in the file, up to one for every character, and keeps them all, while check reads only the first one's
 * code, message and offset. With stack traces, 1 MB of ] took 1.4 GB, and 1.75 MB ran Node out of memory.
 */
const withoutStackTraces = <A>(parse: () => A): A => {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 0
  try {
    return parse()
  } finally {
    Error.stackTraceLimit = limit
  }
}

/**
 * The document the text holds; lineCounter gets its lines. The parser's own check that no key is written twice is off,
 * since the walk over the document makes it.
 */
export const documentOf = (text: string, lineCounter: LineCounter): Document.Parsed => {
  const options = { merge: true, lineCounter, prettyErrors: false, keepSourceTokens: true, uniqueKeys: false }
  const ordered = orderedTags()
  return withoutStackTraces(() => parseDocument(text, { ...options, customTags: (tags) => [...ordered, ...tags] }))
}
