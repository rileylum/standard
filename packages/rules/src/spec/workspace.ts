import { Schema } from "effect"
import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, visit } from "yaml"
import type { Alias, Document, Node, Pair, YAMLMap, YAMLSeq } from "yaml"
import { overriddenName } from "./overrides.ts"
import type { Override } from "./overrides.ts"

/**
 * What check reads from a pnpm-workspace.yaml: its packages: globs and its overrides, with the lines they are written
 * on. The yaml package parses the file, so valid YAML (flow lists over several lines, comments, quotes, anchors,
 * aliases, merge keys) is read as pnpm reads it; what check can't read fails closed, naming its line. pnpm's parser is
 * looser, and reads some YAML that isn't valid, such as a flow list whose lines are indented with tabs or not at all.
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
   * "document": the file itself, so nothing else is read. "packages": the packages: value or one of its entries
   * (overrides are still read). "entry": overrides: as a whole, or one override.
   */
  readonly scope: "entry" | "packages" | "document"
  /** For "document" and "packages": what is wrong (the parser's error text, or a fixed phrase). */
  readonly reason?: string
  /** For "document" and "packages": which kind of problem reason describes, so a caller can say how to fix it. */
  readonly kind?: UnreadableKind
}

/**
 * Why a document or its packages: can't be read: invalid YAML (an alias that names no anchor, or a merge key that brings
 * in anything but mappings, included), a top level that isn't a mapping, a second document, a key written twice, more
 * aliases than check follows, a key that isn't a name (a list or mapping as a key), packages: that isn't a list, or an
 * entry of it that isn't a glob string.
 */
export type UnreadableKind =
  | "parse"
  | "not-mapping"
  | "second-document"
  | "duplicate-key"
  | "alias-limit"
  | "unnamed-key"
  | "not-globs"
  | "not-a-glob"

/** What check reads from a pnpm-workspace.yaml. */
export interface Workspace {
  /** The packages: globs with their 1-based lines; [] when the key is absent. */
  readonly packages: ReadonlyArray<Glob>
  /** The overrides, each with the line its key is written on (in the anchored mapping, for a merged one). */
  readonly overrides: ReadonlyArray<Override>
  /** What check can't read. */
  readonly unreadable: ReadonlyArray<Unreadable>
}

/** The source, its line counter (which turns a node's offset into its line) and the nodes its aliases name. */
interface Source {
  readonly doc: Document.Parsed
  readonly lines: ReadonlyArray<string>
  readonly counter: LineCounter
  /** Each alias in document order and the node it names; undefined for one that names no anchor before it. */
  readonly targets: ReadonlyMap<Alias, Written>
}

/**
 * The alias and merge-key resolutions check follows, as the yaml package counts them (its maxAliasCount, where an alias
 * inside an aliased value multiplies): more than a project writes, few enough to stop an alias bomb.
 */
const MAX_ALIAS_COUNT = 10_000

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

/**
 * The node each alias names: the last one before it with its anchor. One pass finds them all; the yaml package's own
 * resolve walks the document again for each alias, seconds for a file with thousands.
 */
const targetsOf = (doc: Document.Parsed): ReadonlyMap<Alias, Written> => {
  const anchored = new Map<string, Node>()
  const targets = new Map<Alias, Written>()
  visit(doc, {
    Alias: (_key, alias) => {
      targets.set(alias, anchored.get(alias.source))
    },
    Value: (_key, node) => {
      if (node.anchor !== undefined) {
        anchored.set(node.anchor, node)
      }
    }
  })
  return targets
}

/** A node with an alias followed to the node it names; undefined for none, or an alias that names no anchor. */
const resolved = (source: Source, node: Written): Written => (isAlias(node) ? source.targets.get(node) : node)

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

/** What a merge key's value brings in, in order: one node, or each of a list; all mappings once aliasProblem finds none. */
const mergedNodes = (source: Source, pair: Pair): ReadonlyArray<Written> => {
  const value = resolved(source, partOf(pair, "value"))
  return isSeq(value) ? itemsOf(value).map((item) => resolved(source, item)) : [value]
}

const isMapping = (node: Written): node is YAMLMap => isMap(node)

/** What tells an entry from the others in its mapping: its key's text, or its pair for a key that isn't a name. */
type Id = string | Pair

const idOf = ({ key, pair }: Entry): Id => key ?? pair

/** Brings in a merge key's mappings, each key unless one already holds it; the first key written twice in them, if any. */
const merge = (source: Source, entries: Map<Id, Entry>, pair: Pair): Pair | undefined => {
  for (const merged of mergedNodes(source, pair).filter(isMapping)) {
    const inner = entriesOf(source, merged)
    if ("duplicate" in inner) {
      return inner.duplicate
    }
    for (const entry of inner.entries) {
      if (!entries.has(idOf(entry))) {
        entries.set(idOf(entry), entry)
      }
    }
  }
  return undefined
}

/**
 * Puts a key written in the mapping in place: in a merged key's place when it replaces one (a Map keeps the place of a
 * key it holds), else at the end; the pair back if the mapping already wrote a key with its text.
 */
const place = (entries: Map<Id, Entry>, own: Set<Id>, entry: Entry): Pair | undefined => {
  const id = idOf(entry)
  if (own.has(id)) {
    return entry.pair
  }
  own.add(id)
  entries.set(id, entry)
  return undefined
}

/**
 * A mapping's entries in document order, merge keys expanded as pnpm's js-yaml does: a merged key takes the place of
 * the <<, unless a key already holds it (an earlier own key, or an earlier merged mapping); an own key written after
 * a merged one replaces it in place. Keys that aren't names are each their own entry.
 */
const entriesOf = (source: Source, map: YAMLMap): Entries => {
  const entries = new Map<Id, Entry>()
  const own = new Set<Id>()
  for (const pair of map.items) {
    const duplicate = isMergeKey(partOf(pair, "key"))
      ? merge(source, entries, pair)
      : place(entries, own, { key: keyOf(source, partOf(pair, "key")), pair })
    if (duplicate !== undefined) {
      return { duplicate }
    }
  }
  return { entries: [...entries.values()] }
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
const NOT_A_GLOB = "this packages: entry isn't a glob string"

/** One packages: glob, or the entry's own line unreadable when it isn't a non-empty string, as pnpm requires. */
const globOf = (source: Source, item: Written): Glob | Unreadable => {
  const node = resolved(source, item)
  return isScalar(node) && isText(node.value) && node.value !== ""
    ? { glob: node.value, line: lineAt(source, offsetOf(node)) }
    : unreadableAt(source, "packages", { offset: offsetOf(item), reason: NOT_A_GLOB, kind: "not-a-glob" })
}

/**
 * The packages: globs. A value that isn't a list is unreadable at the key's line, and each entry that isn't a glob at its
 * own; either way pnpm refuses the file, so no glob is read.
 */
const packagesOf = (source: Source, pair: Pair | undefined): Pick<Workspace, "packages" | "unreadable"> => {
  const value = pair === undefined ? undefined : resolved(source, partOf(pair, "value"))
  if (pair === undefined || isEmpty(value)) {
    return { packages: [], unreadable: [] }
  }
  if (!isSeq(value)) {
    const problem: Problem = { offset: offsetOf(partOf(pair, "key")), reason: NOT_GLOBS, kind: "not-globs" }
    return { packages: [], unreadable: [unreadableAt(source, "packages", problem)] }
  }
  const read = itemsOf(value).map((item) => globOf(source, item))
  const unreadable = read.filter((entry): entry is Unreadable => "scope" in entry)
  return { packages: unreadable.length > 0 ? [] : read.filter((entry): entry is Glob => "glob" in entry), unreadable }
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

/** The first alias that names no anchor before it, if any: invalid YAML, as pnpm reads it. */
const unresolvedProblem = (source: Source): Problem | undefined => {
  const unresolved = [...source.targets].find(([, node]) => node === undefined)?.[0]
  return unresolved === undefined
    ? undefined
    : {
      offset: offsetOf(unresolved),
      reason: `Unresolved alias (the anchor must be set before the alias): ${unresolved.source}`,
      kind: "parse"
    }
}

const BAD_MERGE = "Merge sources must be maps or map aliases"
const PAST_LIMIT = "its aliases and merge keys take more than 10 000 resolutions"

/**
 * Why a merge key can't be followed, if it can't, given the nodes it sits in (path): it brings in one of them, which
 * never ends and so is past any limit, or something that isn't a mapping (invalid YAML, as pnpm reads it).
 */
const mergeProblem = (source: Source, pair: Pair, path: ReadonlyArray<Document | Node | Pair>): Problem | undefined => {
  const brought = mergedNodes(source, pair)
  if (brought.some((node) => node !== undefined && path.includes(node))) {
    return { offset: pairOffset(pair), reason: PAST_LIMIT, kind: "alias-limit" }
  }
  return brought.every(isMapping) ? undefined : { offset: pairOffset(pair), reason: BAD_MERGE, kind: "parse" }
}

/** The first merge key in the document that can't be followed, if any. */
const firstMergeProblem = (source: Source): Problem | undefined => {
  let found: Problem | undefined
  visit(source.doc, {
    Pair: (_key, pair, path) => {
      found = isMergeKey(partOf(pair, "key")) ? mergeProblem(source, pair, path) : undefined
      return found === undefined ? undefined : visit.BREAK
    }
  })
  return found
}

/**
 * More alias and merge-key resolutions than the limit, if so. The yaml package throws a ReferenceError for that alone,
 * without saying which alias passed the limit, so it is at line 1; any other error is the file's, as a parser's is.
 */
const limitProblem = (source: Source): Problem | undefined => {
  try {
    source.doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT, mapAsMap: true })
    return undefined
  } catch (error) {
    return error instanceof ReferenceError
      ? { offset: undefined, reason: PAST_LIMIT, kind: "alias-limit" }
      : { offset: undefined, reason: error instanceof Error ? error.message : String(error), kind: "parse" }
  }
}

/** Why aliases and merge keys can't be followed, if they can't. With none, each merge key brings in mappings, and ends. */
const aliasProblem = (source: Source): Problem | undefined =>
  unresolvedProblem(source) ?? firstMergeProblem(source) ?? limitProblem(source)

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
 * Reads a pnpm-workspace.yaml as pnpm does (YAML 1.2 with merge keys). Invalid YAML, a second document, an alias or
 * merge key that can't be followed, a top level that isn't a mapping, a top-level key that isn't a name, or a key
 * written twice (at the top level or in overrides:) makes the whole document unreadable at its line; then nothing else
 * is read. A packages: that isn't a list, or an entry of it that isn't a non-empty string, is unreadable at its line,
 * and overrides are still read; overrides: that isn't a mapping, or an override whose key isn't a name or whose value
 * isn't a string, is an unreadable entry. An empty or falsy packages: or overrides: is absent, as pnpm reads it. A lone
 * CR ends a line, as pnpm reads it.
 */
export const workspace = (written: string): Workspace => {
  const text = written.replaceAll(/\r(?!\n)/gu, "\n")
  const counter = new LineCounter()
  const doc = parseDocument(text, { merge: true, lineCounter: counter, prettyErrors: false })
  const source: Source = { doc, lines: text.replace(/^﻿/u, "").split(/\r?\n/u), counter, targets: targetsOf(doc) }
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
