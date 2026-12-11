import { Schema } from "effect"
import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, visit } from "yaml"
import type { Document, Node, Pair, YAMLMap, YAMLSeq } from "yaml"
import { overriddenName } from "./overrides.ts"
import type { Override } from "./overrides.ts"

/**
 * What check reads from a pnpm-workspace.yaml: its packages: globs and its overrides, with the lines they are written
 * on. The yaml package parses the file, so any shape pnpm reads (flow lists over several lines, comments, quotes,
 * anchors, aliases, merge keys) is read the same; what check still can't read fails closed, naming its line.
 */

/** A packages: glob and its 1-based line. */
interface Glob {
  readonly glob: string
  readonly line: number
}

/** Something check can't read, at its line. */
interface Unreadable {
  readonly line: number
  /** The source line at line, trimmed. */
  readonly text: string
  /**
   * "document": the file itself, so nothing else is read. "packages": the packages: value (overrides are still read).
   * "entry": overrides: as a whole, or one override.
   */
  readonly scope: "entry" | "packages" | "document"
  /** For "document" and "packages": what is wrong (the parser's error text, or a fixed phrase). */
  readonly reason?: string
  /** For "document" and "packages": which kind of problem reason describes, so a caller can say how to fix it. */
  readonly kind?: UnreadableKind
}

/**
 * Why a document or its packages: can't be read: invalid YAML (an alias that names no anchor included), a top level
 * that isn't a mapping, a second document, a key written twice, more aliases than check follows, a key that isn't a
 * name (a list or mapping as a key), or packages: that isn't a list of globs.
 */
export type UnreadableKind =
  | "parse"
  | "not-mapping"
  | "second-document"
  | "duplicate-key"
  | "alias-limit"
  | "unnamed-key"
  | "not-globs"

/** What check reads from a pnpm-workspace.yaml. */
export interface Workspace {
  /** The packages: globs with their 1-based lines; [] when the key is absent. */
  readonly packages: ReadonlyArray<Glob>
  /** The overrides, each with the line its key is written on (in the anchored mapping, for a merged one). */
  readonly overrides: ReadonlyArray<Override>
  /** What check can't read. */
  readonly unreadable: ReadonlyArray<Unreadable>
}

/** The source and its line counter, which turns a node's offset into its line. */
interface Source {
  readonly doc: Document.Parsed
  readonly lines: ReadonlyArray<string>
  readonly counter: LineCounter
}

/** Merge keys and aliases past this many are refused, as the yaml package's default refuses an alias bomb. */
const MAX_ALIAS_COUNT = 100

const lineAt = (source: Source, offset: number | undefined): number =>
  offset === undefined ? 1 : source.counter.linePos(offset).line

/** What is wrong, and its kind, for a "document" or "packages" unreadable. */
interface Problem {
  readonly offset: number | undefined
  readonly reason: string
  readonly kind: UnreadableKind
}

const entryAt = (source: Source, offset: number | undefined): Unreadable => {
  const line = lineAt(source, offset)
  return { line, text: (source.lines[line - 1] ?? "").trim(), scope: "entry" }
}

const unreadableAt = (source: Source, scope: "packages" | "document", { offset, reason, kind }: Problem): Unreadable => ({
  ...entryAt(source, offset),
  scope,
  reason,
  kind
})

const documentUnreadable = (source: Source, problem: Problem): Workspace => ({
  packages: [],
  overrides: [],
  unreadable: [unreadableAt(source, "document", problem)]
})

/** A scalar's value pnpm reads as a string: a string. */
const isText = Schema.is(Schema.String)
/** A key's value pnpm reads as its text: a string, or a number or boolean written as one (1: x is the key "1"). */
const isKeyText = Schema.is(Schema.Union([Schema.String, Schema.Number, Schema.Boolean]))
/** The value the yaml package gives a merge key (<<), which YAML 1.1 reads as "bring in this mapping's keys". */
const isMergeValue = Schema.is(Schema.Symbol)

/** A node as written: a scalar, collection or alias; undefined for none (an empty key or value). */
type Written = Node | undefined

/** A pair's key or value as a node. */
const partOf = (pair: Pair, part: "key" | "value"): Written => {
  const node = pair[part]
  return isNode(node) ? node : undefined
}

/** A sequence's items as nodes. */
const itemsOf = (seq: YAMLSeq): ReadonlyArray<Written> => seq.items.map((item) => (isNode(item) ? item : undefined))

/** A node with an alias followed to the node it names; undefined for none, or an alias that names no anchor. */
const resolved = (source: Source, node: Written): Written => (isAlias(node) ? node.resolve(source.doc) : node)

const offsetOf = (node: Written): number | undefined => node?.range?.[0]

const isMergeKey = (key: Written): boolean => isScalar(key) && isMergeValue(key.value)

/** One key of a mapping and its pair; key is undefined for a key that isn't a name (a list or mapping). */
interface Entry {
  readonly key: string | undefined
  readonly pair: Pair
}

/** A mapping's entries, or the first key written twice in it (by its text: 1 and "1" are one key, as pnpm reads). */
type Entries = { readonly entries: ReadonlyArray<Entry> } | { readonly duplicate: Pair }

const DUPLICATE = "Map keys must be unique"

/** The mappings a merge key's value brings in, in order: one mapping, or a list of them. */
const mergedMaps = (source: Source, pair: Pair): ReadonlyArray<YAMLMap> => {
  const value = resolved(source, partOf(pair, "value"))
  const from = isSeq(value) ? itemsOf(value).map((item) => resolved(source, item)) : [value]
  return from.filter((node): node is YAMLMap => isMap(node))
}

/** Where an entry with this key already stands among entries; -1 for none, and always for a key that isn't a name. */
const indexOf = (entries: ReadonlyArray<Entry>, key: string | undefined): number =>
  key === undefined ? -1 : entries.findIndex((entry) => entry.key === key)

/** Brings in a merge key's mappings, each key unless one already holds it; the first key written twice in them, if any. */
const merge = (source: Source, entries: Array<Entry>, pair: Pair): Pair | undefined => {
  for (const merged of mergedMaps(source, pair)) {
    const inner = entriesOf(source, merged)
    if ("duplicate" in inner) {
      return inner.duplicate
    }
    entries.push(...inner.entries.filter((entry) => indexOf(entries, entry.key) === -1))
  }
  return undefined
}

/**
 * Puts a key written in the mapping in place: in a merged key's place when it replaces one, else at the end; the pair
 * back if the mapping already wrote a key with its text.
 */
const place = (entries: Array<Entry>, own: Set<string>, entry: Entry): Pair | undefined => {
  if (entry.key !== undefined && own.has(entry.key)) {
    return entry.pair
  }
  if (entry.key !== undefined) {
    own.add(entry.key)
  }
  const index = indexOf(entries, entry.key)
  if (index === -1) {
    entries.push(entry)
  } else {
    entries[index] = entry
  }
  return undefined
}

/**
 * A mapping's entries in document order, merge keys expanded as pnpm's js-yaml does: a merged key takes the place of
 * the <<, unless a key already holds it (an earlier own key, or an earlier merged mapping); an own key written after
 * a merged one replaces it in place. Keys that aren't names are each their own entry.
 */
const entriesOf = (source: Source, map: YAMLMap): Entries => {
  const entries: Array<Entry> = []
  const own = new Set<string>()
  for (const pair of map.items) {
    const duplicate = isMergeKey(partOf(pair, "key"))
      ? merge(source, entries, pair)
      : place(entries, own, { key: keyOf(source, partOf(pair, "key")), pair })
    if (duplicate !== undefined) {
      return { duplicate }
    }
  }
  return { entries }
}

const pairOffset = (pair: Pair): number | undefined => offsetOf(partOf(pair, "key")) ?? offsetOf(partOf(pair, "value"))

const duplicateProblem = (pair: Pair): Problem => ({ offset: pairOffset(pair), reason: DUPLICATE, kind: "duplicate-key" })

/** A key's text, as pnpm reads it (a number key is its digits); undefined for a key that isn't a scalar. */
const keyOf = (source: Source, key: Written): string | undefined => {
  const node = resolved(source, key)
  return isScalar(node) && isKeyText(node.value) ? String(node.value) : undefined
}

/** A falsy value pnpm's validator reads as no value: null, false, 0, "". */
const isEmpty = (node: Written): boolean => node === undefined || (isScalar(node) && !node.value)

const NOT_GLOBS = "packages: isn't a list of globs"

/** The packages: globs, or the key's line unreadable when it isn't a list of non-empty strings, as pnpm requires. */
const packagesOf = (source: Source, pair: Pair | undefined): Pick<Workspace, "packages" | "unreadable"> => {
  const value = pair === undefined ? undefined : resolved(source, partOf(pair, "value"))
  if (pair === undefined || isEmpty(value)) {
    return { packages: [], unreadable: [] }
  }
  const items = isSeq(value) ? itemsOf(value).map((item) => resolved(source, item)) : []
  const globs = items.flatMap((item) =>
    isScalar(item) && isText(item.value) && item.value !== ""
      ? [{ glob: item.value, line: lineAt(source, offsetOf(item)) }]
      : []
  )
  return isSeq(value) && globs.length === items.length
    ? { packages: globs, unreadable: [] }
    : {
      packages: [],
      unreadable: [unreadableAt(source, "packages", { offset: offsetOf(partOf(pair, "key")), reason: NOT_GLOBS, kind: "not-globs" })]
    }
}

/** One override, or its key's line unreadable when its key isn't a name or its value isn't a string. */
const overrideOf = (source: Source, { key, pair }: Entry): Override | Unreadable => {
  const value = resolved(source, partOf(pair, "value"))
  const offset = pairOffset(pair)
  return key === undefined || key === "" || !isScalar(value) || !isText(value.value)
    ? entryAt(source, offset)
    : { key, name: overriddenName(key), spec: value.value, line: lineAt(source, offset) }
}

/**
 * The overrides, or the key's line unreadable when overrides: isn't a mapping; a key written twice in it makes the
 * whole document unreadable, as pnpm refuses it.
 */
const overridesOf = (source: Source, pair: Pair | undefined): Pick<Workspace, "overrides" | "unreadable"> | Problem => {
  const value = pair === undefined ? undefined : resolved(source, partOf(pair, "value"))
  if (pair === undefined || isEmpty(value)) {
    return { overrides: [], unreadable: [] }
  }
  if (!isMap(value)) {
    return { overrides: [], unreadable: [entryAt(source, offsetOf(partOf(pair, "key")))] }
  }
  const entries = entriesOf(source, value)
  if ("duplicate" in entries) {
    return duplicateProblem(entries.duplicate)
  }
  const read = entries.entries.map((entry) => overrideOf(source, entry))
  return {
    overrides: read.filter((entry): entry is Override => "spec" in entry),
    unreadable: read.filter((entry): entry is Unreadable => "scope" in entry)
  }
}

/** The first alias that names no anchor before it, if any: pnpm refuses the file then. */
const unresolvedAlias = (source: Source): { readonly offset: number | undefined; readonly name: string } | undefined => {
  let found: { readonly offset: number | undefined; readonly name: string } | undefined
  visit(source.doc, {
    Alias: (_key, node) => {
      if (node.resolve(source.doc) !== undefined) {
        return undefined
      }
      found = { offset: node.range?.[0], name: node.source }
      return visit.BREAK
    }
  })
  return found
}

/**
 * Why aliases can't be followed, if they can't: one that names no anchor (invalid YAML, as pnpm reads it), or more
 * alias and merge-key resolutions than the limit (a mapping merged into itself never ends, so it hits the limit too).
 */
const aliasProblem = (source: Source): Problem | undefined => {
  const unresolved = unresolvedAlias(source)
  if (unresolved !== undefined) {
    return {
      offset: unresolved.offset,
      reason: `Unresolved alias (the anchor must be set before the alias): ${unresolved.name}`,
      kind: "parse"
    }
  }
  try {
    source.doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT, mapAsMap: true })
    return undefined
  } catch (error) {
    return { offset: undefined, reason: error instanceof Error ? error.message : String(error), kind: "alias-limit" }
  }
}

/** The kind of a parser error, by its code; any other code is invalid YAML. */
const ERROR_KINDS = new Map<string, UnreadableKind>([
  ["MULTIPLE_DOCS", "second-document"],
  ["DUPLICATE_KEY", "duplicate-key"]
])

const kindOfError = (code: string): UnreadableKind => ERROR_KINDS.get(code) ?? "parse"

/** Why the document can't be read at all, if it can't: a parser error, a second document, a key twice, or aliases. */
const documentProblem = (source: Source): Problem | undefined => {
  const error = source.doc.errors[0]
  if (error !== undefined) {
    const kind = kindOfError(error.code)
    return { offset: error.pos[0], reason: kind === "second-document" ? "a second document starts here" : error.message, kind }
  }
  return aliasProblem(source)
}

/** The top level's entries by key, or why they can't be read: a key written twice, or a key that isn't a name. */
const topLevel = (source: Source, top: YAMLMap): ReadonlyMap<string, Pair> | Problem => {
  const read = entriesOf(source, top)
  if ("duplicate" in read) {
    return duplicateProblem(read.duplicate)
  }
  const unnamed = read.entries.find((entry) => entry.key === undefined)
  if (unnamed !== undefined) {
    return { offset: pairOffset(unnamed.pair), reason: "a key here isn't a name (it is a list or a mapping)", kind: "unnamed-key" }
  }
  return new Map(read.entries.map((entry) => [entry.key ?? "", entry.pair]))
}

const isProblem = (read: object): read is Problem => "kind" in read

/**
 * Reads a pnpm-workspace.yaml as pnpm does (YAML 1.2 with merge keys). Invalid YAML, a second document, an alias
 * that can't be followed, a top level that isn't a mapping, a top-level key that isn't a name, or a key written twice
 * (at the top level or in overrides:) makes the whole document unreadable at its line; then nothing else is read. A
 * packages: that isn't a list of non-empty strings is unreadable, and overrides are still read; overrides: that isn't
 * a mapping, or an override whose key isn't a name or whose value isn't a string, is an unreadable entry. An empty or
 * falsy packages: or overrides: is absent, as pnpm reads it. A lone CR ends a line, as pnpm reads it.
 */
export const workspace = (written: string): Workspace => {
  const text = written.replaceAll(/\r(?!\n)/gu, "\n")
  const counter = new LineCounter()
  const doc = parseDocument(text, { merge: true, lineCounter: counter, prettyErrors: false })
  const source: Source = { doc, lines: text.replace(/^﻿/u, "").split(/\r?\n/u), counter }
  const problem = documentProblem(source)
  if (problem !== undefined) {
    return documentUnreadable(source, problem)
  }
  const top = resolved(source, doc.contents ?? undefined)
  if (top === undefined || (isScalar(top) && top.value === null)) {
    return { packages: [], overrides: [], unreadable: [] }
  }
  if (!isMap(top)) {
    return documentUnreadable(source, { offset: offsetOf(top), reason: "the top level isn't a mapping", kind: "not-mapping" })
  }
  const keys = topLevel(source, top)
  if (isProblem(keys)) {
    return documentUnreadable(source, keys)
  }
  const overrides = overridesOf(source, keys.get("overrides"))
  if (isProblem(overrides)) {
    return documentUnreadable(source, overrides)
  }
  const packages = packagesOf(source, keys.get("packages"))
  return {
    packages: packages.packages,
    overrides: overrides.overrides,
    unreadable: [...packages.unreadable, ...overrides.unreadable]
  }
}
