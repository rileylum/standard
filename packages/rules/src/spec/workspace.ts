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
}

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

const unreadableAt = (
  source: Source,
  offset: number | undefined,
  scope: Unreadable["scope"],
  reason?: string
): Unreadable => {
  const line = lineAt(source, offset)
  const text = (source.lines[line - 1] ?? "").trim()
  return reason === undefined ? { line, text, scope } : { line, text, scope, reason }
}

const documentUnreadable = (source: Source, offset: number | undefined, reason: string): Workspace => ({
  packages: [],
  overrides: [],
  unreadable: [unreadableAt(source, offset, "document", reason)]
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

/** A mapping's pairs as a key → pair map, merge keys expanded: its own keys win, then earlier merged mappings. */
const pairsOf = (source: Source, map: YAMLMap): ReadonlyMap<string, Pair> => {
  const own = new Map<string, Pair>()
  const merged = new Map<string, Pair>()
  for (const pair of map.items) {
    if (isMergeKey(partOf(pair, "key"))) {
      const value = resolved(source, partOf(pair, "value"))
      const sources = isSeq(value) ? itemsOf(value).map((item) => resolved(source, item)) : [value]
      for (const [key, inner] of sources.flatMap((from) => (isMap(from) ? [...pairsOf(source, from)] : []))) {
        merged.set(key, merged.get(key) ?? inner)
      }
    } else {
      own.set(keyOf(source, partOf(pair, "key")) ?? "", pair)
    }
  }
  return new Map([...merged, ...own])
}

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
    : { packages: [], unreadable: [unreadableAt(source, offsetOf(partOf(pair, "key")), "packages", NOT_GLOBS)] }
}

/** One override, or its key's line unreadable when its key or value isn't a string. */
const overrideOf = (source: Source, pair: Pair): Override | Unreadable => {
  const key = keyOf(source, partOf(pair, "key"))
  const value = resolved(source, partOf(pair, "value"))
  const offset = offsetOf(partOf(pair, "key")) ?? offsetOf(partOf(pair, "value"))
  return key === undefined || key === "" || !isScalar(value) || !isText(value.value)
    ? unreadableAt(source, offset, "entry")
    : { key, name: overriddenName(key), spec: value.value, line: lineAt(source, offset) }
}

/** The overrides, or the key's line unreadable when overrides: isn't a mapping. */
const overridesOf = (source: Source, pair: Pair | undefined): Pick<Workspace, "overrides" | "unreadable"> => {
  const value = pair === undefined ? undefined : resolved(source, partOf(pair, "value"))
  if (pair === undefined || (isScalar(value) && value.value === null)) {
    return { overrides: [], unreadable: [] }
  }
  if (!isMap(value)) {
    return { overrides: [], unreadable: [unreadableAt(source, offsetOf(partOf(pair, "key")), "entry")] }
  }
  const read = [...pairsOf(source, value).values()].map((entry) => overrideOf(source, entry))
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

/** Why aliases can't be followed (one that names no anchor, or too many), if they can't. */
const aliasProblem = (source: Source): { readonly offset: number | undefined; readonly reason: string } | undefined => {
  const unresolved = unresolvedAlias(source)
  if (unresolved !== undefined) {
    return { offset: unresolved.offset, reason: `Unresolved alias (the anchor must be set before the alias): ${unresolved.name}` }
  }
  try {
    source.doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT, mapAsMap: true })
    return undefined
  } catch (error) {
    return { offset: undefined, reason: error instanceof Error ? error.message : String(error) }
  }
}

/** Why the document can't be read at all, if it can't: a parser error, a second document, or aliases. */
const documentProblem = (source: Source): { readonly offset: number | undefined; readonly reason: string } | undefined => {
  const error = source.doc.errors[0]
  if (error !== undefined) {
    return {
      offset: error.pos[0],
      reason: error.code === "MULTIPLE_DOCS" ? "a second document starts here" : error.message
    }
  }
  return aliasProblem(source)
}

/**
 * Reads a pnpm-workspace.yaml as pnpm does (YAML 1.2 with merge keys). Invalid YAML, a second document, an alias
 * that can't be followed, or a top level that isn't a mapping makes the whole document unreadable at its line; then
 * nothing else is read. A packages: that isn't a list of non-empty strings is unreadable, and overrides are still
 * read; overrides: that isn't a mapping, or an override whose value isn't a string, is an unreadable entry. An empty
 * packages: or overrides: is absent, as pnpm reads it.
 */
export const workspace = (text: string): Workspace => {
  const counter = new LineCounter()
  const doc = parseDocument(text, { merge: true, lineCounter: counter, prettyErrors: false })
  const source: Source = { doc, lines: text.replace(/^﻿/u, "").split(/\r?\n/u), counter }
  const problem = documentProblem(source)
  if (problem !== undefined) {
    return documentUnreadable(source, problem.offset, problem.reason)
  }
  const top = resolved(source, doc.contents ?? undefined)
  if (top === undefined || (isScalar(top) && top.value === null)) {
    return { packages: [], overrides: [], unreadable: [] }
  }
  if (!isMap(top)) {
    return documentUnreadable(source, offsetOf(top), "the top level isn't a mapping")
  }
  const keys = pairsOf(source, top)
  const packages = packagesOf(source, keys.get("packages"))
  const overrides = overridesOf(source, keys.get("overrides"))
  return {
    packages: packages.packages,
    overrides: overrides.overrides,
    unreadable: [...packages.unreadable, ...overrides.unreadable]
  }
}
