import { Document, parseDocument } from "yaml"
import type { CollectionTag, LineCounter } from "yaml"

/**
 * How the yaml package parses a pnpm-workspace.yaml for check: its options, its ordered maps held to a limit, and its
 * errors without stack traces. workspace.ts reads what the document holds.
 */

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
