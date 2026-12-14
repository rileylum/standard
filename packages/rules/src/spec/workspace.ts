import { Schema } from "effect"
import { isAlias, isCollection, isDocument, isMap, isNode, isPair, isScalar, isSeq, LineCounter } from "yaml"
import type { Alias, CST, Document, Node, Pair, YAMLMap, YAMLParseError, YAMLSeq } from "yaml"
import { overriddenName } from "./overrides.ts"
import type { Override } from "./overrides.ts"
import { documentOf, tooDeepAt } from "./workspace-parse.ts"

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
  | "parse" | "not-mapping" | "second-document" | "duplicate-key" | "alias-limit" | "unnamed-key" | "not-globs" | "not-a-glob"

/** What check reads from a pnpm-workspace.yaml. */
export interface Workspace {
  /** The packages: globs with their 1-based lines; [] when the key is absent. */
  readonly packages: ReadonlyArray<Glob>
  /** The overrides, each with the line its key is written on (in the anchored mapping, for a merged one). */
  readonly overrides: ReadonlyArray<Override>
  /** What check can't read. */
  readonly unreadable: ReadonlyArray<Unreadable>
}

/** What one walk over a document finds: its aliases, its first key written twice, and what may still be wrong in it. */
interface Found {
  /**
   * Each alias in document order, up to pastLimit, and the node it names; undefined for one that names no anchor before
   * it, or an ordered map's item.
   */
  readonly targets: ReadonlyMap<Alias, Written>
  /** The first alias past MAX_ALIAS_COUNT, if any. */
  readonly pastLimit: Alias | undefined
  /** The offset of the first key written twice in its mapping, as the yaml package compares keys; Infinity for none. */
  readonly repeated: number
  /** Each merge key's pair, in document order. */
  readonly merges: ReadonlyArray<Pair>
  /** Each ordered map (!!omap). */
  readonly ordered: ReadonlyArray<YAMLSeq>
}

/** The source's lines, and its line counter, which turns a node's offset into its line. */
interface Text {
  readonly lines: ReadonlyArray<string>
  readonly counter: LineCounter
}

/** The source and what the walk over it finds. */
interface Source extends Found, Text {
  readonly doc: Document.Parsed
  /** The entries of each mapping read so far, so one that many merge keys bring in is worked out once. */
  readonly entries: Map<YAMLMap, ReadonlyArray<Entry>>
  /** How many keys merge keys have brought in so far, counted each time, held already or not. */
  brought: number
}

/**
 * The alias resolutions check follows in one file. Each alias counts one, whatever it names, and the aliases inside an
 * aliased value count again each time that value is named, so nested ones multiply; a merge key that names a list counts
 * the list's entries too. It bounds the aliases the reader follows and the mappings they bring in, and so how deep they
 * nest. Bringing a mapping in still costs its keys, which MAX_BROUGHT_KEYS bounds. More than a project writes, few enough
 * to stop an alias bomb.
 */
const MAX_ALIAS_COUNT = 10_000

/**
 * The keys merge keys bring into the mappings check reads, in one file. Each key counts each time it is brought in, also
 * when the mapping holds it already. Mappings that each merge one wide mapping copy its keys once each, so without it the
 * copies grow with the square of the file. pnpm's parser copies them too, and is slow on such a file.
 */
const MAX_BROUGHT_KEYS = 1_000_000

/** The reason a file past MAX_BROUGHT_KEYS is refused. A caller tells each limit's fix by its reason, not its kind. */
export const TOO_MANY_MERGED = "its merge keys bring in more than 1 000 000 keys"

/**
 * The longest file check parses, in characters (UTF-16 code units, as a string's length counts them). A parse's time and
 * memory grow with the text, so this bounds them, whatever the file holds: of the files tooDeepAt lets by, the worst
 * measured take nearly 5 s of CPU, garbage collection included, or 950 MB, at this length. It is far more than a project
 * writes; pnpm has no such limit.
 */
const MAX_WORKSPACE_LENGTH = 1_000_000

/** The reason a file past MAX_WORKSPACE_LENGTH is refused. */
export const TOO_LONG = "it is longer than 1 000 000 characters"

const lineAt = (source: Text, offset: number | undefined): number =>
  offset === undefined ? 1 : source.counter.linePos(offset).line

/** What is wrong, and its kind, for a "document" or "packages" unreadable. */
interface Problem {
  readonly offset: number | undefined
  readonly reason: string
  readonly kind: UnreadableKind
}

const isProblem = (read: object): read is Problem => "kind" in read

const entryOn = ({ lines }: Text, line: number): Unreadable => ({ line, text: (lines[line - 1] ?? "").trim(), scope: "entry" })

const entryAt = (source: Text, offset: number | undefined): Unreadable => entryOn(source, lineAt(source, offset))

const unreadableAt = (source: Text, scope: "packages" | "document", { offset, reason, kind }: Problem): Unreadable =>
  ({ ...entryAt(source, offset), scope, reason, kind })

const documentUnreadable = (source: Text, problem: Problem): Workspace =>
  ({ packages: [], overrides: [], unreadable: [unreadableAt(source, "document", problem)] })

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

/** What a node can sit in. */
type Holder = Document | Node | Pair

/** How many entries a merge key brings in through an alias to a list (<<: *list), given what the alias sits in; else 0. */
const listedBy = (target: Written, holder: Holder | undefined): number =>
  isSeq(target) && isPair(holder) && isMergeKey(partOf(holder, "key")) ? target.items.length : 0

/** Where something sits in its holder: an index, a pair's "key" or "value", or null at the top level. */
type Place = number | "key" | "value" | null

/** What sits in a holder, each at its place, in document order. */
const partsOf = (holder: Holder): Iterator<readonly [Place, unknown], undefined> => {
  if (isCollection(holder)) {
    return holder.items.entries()
  }
  const parts: ReadonlyArray<readonly [Place, unknown]> = isPair(holder) ? [["key", holder.key], ["value", holder.value]] : []
  return (isDocument(holder) ? [[null, holder.contents] as const] : parts).values()
}

/**
 * Calls enter with each node and pair of the document, in document order, and what it sits in (path), outermost first.
 * The path is one array that the walk changes as it goes, so enter can't keep it. The yaml package's visit copies the path
 * at every collection, so 25 000 small mappings 800 deep took one visit over 300 ms.
 */
const walk = (doc: Document.Parsed, enter: (place: Place, node: Node | Pair, path: ReadonlyArray<Holder>) => void): void => {
  const path: Array<Holder> = [doc]
  const rest = [partsOf(doc)]
  for (let parts = rest.at(-1); parts !== undefined; parts = rest.at(-1)) {
    const [place, node] = parts.next().value ?? [undefined, undefined]
    if (place === undefined) {
      rest.pop()
      path.pop()
    } else if (isNode(node) || isPair(node)) {
      enter(place, node, path)
      if (!isScalar(node)) {
        path.push(node)
        rest.push(partsOf(node))
      }
    }
  }
}

/**
 * The tokens before a pair's key or value, or a list's item, which hold its tag and anchor; [] for anything else. Those
 * before an item written as a pair (- a: 1) are its key's, so the item has none.
 */
const propsAt = (place: Place, holder: Holder | undefined): ReadonlyArray<CST.SourceToken> => {
  if (isPair(holder)) {
    return holder.srcToken?.[place === "key" ? "start" : "sep"] ?? []
  }
  const list = isSeq(holder) ? holder.srcToken : undefined
  const item = list !== undefined && "items" in list ? list.items[Number(place)] : undefined
  return item === undefined || item.sep !== undefined ? [] : item.start
}

/** A node that has opened with an anchor. */
interface Anchored {
  /**
   * The node; for an item of an ordered map (!!omap, !!pairs), its pair. The yaml package keeps only that of the mapping
   * the item is written as, so an alias to it can't be followed.
   */
  readonly node: Node | Pair
  /** Whether its anchor names it again when it closes. pnpm's parser does that for any node but one whose tag is a lone "!". */
  readonly regains: boolean
  /** The nearest node around it with the same anchor, of those that regain it. */
  readonly outer: Anchored | undefined
}

/**
 * What an anchor names at a place inside these holders (path). pnpm's parser sets an anchor when its node opens and again
 * when it closes, so an anchor used again inside its own node names the inner node until the outer one closes, and then
 * the outer one. The walk out starts at the node anchored holds, and leaves there the one it stops at: those it passes
 * have closed, and stay closed, so each is passed once, however many aliases name the anchor.
 */
const namedAt = (anchored: Map<string, Anchored>, anchor: string, path: ReadonlyArray<Holder>): Anchored | undefined => {
  let named = anchored.get(anchor)
  while (named?.outer !== undefined && !path.includes(named.outer.node)) {
    named = named.outer
    anchored.set(anchor, named)
  }
  return named
}

/** Where these tokens end; undefined for none. */
const endOf = (tokens: ReadonlyArray<CST.SourceToken> | undefined): number | undefined =>
  tokens?.slice(-1).map(({ offset, source }) => offset + source.length)[0]

/** Where a pair ends, as the yaml package has it: where its value does, an empty one included, or else its key. */
const pairEnd = (pair: Pair): number | undefined =>
  partOf(pair, "value")?.range?.[2] ?? endOf(pair.srcToken?.sep) ?? partOf(pair, "key")?.range?.[2]

/**
 * The offset of the first key written twice in the mapping, if any. Keys are equal as the yaml package has it: scalars
 * with one value, so 1 and "1" are two keys, 0 and -0 one, and .nan never equals itself. Its own check compares each key
 * with every one before it, so a mapping of 40 000 keys took it seconds. The offset is the one it reports: the end of the
 * key's ?, tag, anchor and indent, or with none of them the end of the pair before, which can be on the line above.
 */
const repeatedIn = ({ items }: YAMLMap): number | undefined => {
  const seen = new Set<unknown>()
  const at = items.findIndex(({ key }) => isScalar(key) && !Number.isNaN(key.value) && seen.size === seen.add(key.value).size)
  // The first key is never a repeat, so there is a pair before.
  const [before, pair] = at === -1 ? [] : items.slice(at - 1, at + 1)
  return before && (endOf(pair?.srcToken?.start) ?? pairEnd(before))
}

/**
 * Finds, in one walk, the node each alias names, as pnpm's parser has it, the first alias past the limit, where it stops
 * following them, and the rest of Found. The yaml package's own resolve and count aren't used: they walk the document
 * again for each alias, and count an alias to an empty collection as none, so 6 KB of aliases took them a minute.
 */
const find = (doc: Document.Parsed): Found => {
  /** For each anchor, the last node to open with it, or the one namedAt has walked out to since. */
  const anchored = new Map<string, Anchored>()
  const targets = new Map<Alias, Written>()
  /** What following the aliases inside each anchored node takes, so far. */
  const inside = new Map<Holder, number>()
  const merges: Array<Pair> = []
  const ordered: Array<YAMLSeq> = []
  let repeated = Infinity
  let total = 0
  let pastLimit: Alias | undefined
  // Unless a %TAG line gives "!" a meaning of its own.
  const isLoneTag = ({ type, source }: CST.SourceToken) => type === "tag" && source === "!" && (doc.directives.tags["!"] ?? "!") === "!"
  const open = (place: Place, node: Exclude<Node, Alias> | Pair, path: ReadonlyArray<Holder>): void => {
    const props = isPair(node) || node.anchor !== undefined ? propsAt(place, path.at(-1)) : []
    const anchor = isPair(node) ? props.find(({ type }) => type === "anchor")?.source.slice(1) : node.anchor
    if (anchor !== undefined) {
      const named = namedAt(anchored, anchor, path)
      const outer = named?.regains === true && path.includes(named.node) ? named : named?.outer
      anchored.set(anchor, { node, regains: !props.some(isLoneTag), outer })
      inside.set(node, 0)
    }
  }
  const follow = (alias: Alias, path: ReadonlyArray<Holder>): void => {
    const named = namedAt(anchored, alias.source, path)?.node
    const target = isNode(named) ? named : undefined
    const taken = 1 + (target === undefined ? 0 : inside.get(target) ?? 0) + listedBy(target, path.at(-1))
    targets.set(alias, target)
    for (const holder of path.filter((each) => inside.has(each))) {
      inside.set(holder, (inside.get(holder) ?? 0) + taken)
    }
    total += taken
    pastLimit = total > MAX_ALIAS_COUNT ? alias : undefined
  }
  const note = (node: Node | Pair): void => {
    if (isPair(node) && isMergeKey(partOf(node, "key"))) {
      merges.push(node)
    } else if (isSeq(node) && node.tag === ORDERED_MAP) {
      ordered.push(node)
    } else if (isMap(node)) {
      repeated = Math.min(repeated, repeatedIn(node) ?? Infinity)
    }
  }
  walk(doc, (place, node, path) => {
    if (!isAlias(node)) {
      open(place, node, path)
      note(node)
    } else if (pastLimit === undefined) {
      follow(node, path)
    }
  })
  return { targets, pastLimit, repeated, merges, ordered }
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

/** A mapping's entries, or why it can't be read: a key written twice (by its text: 1 and "1" are one key, as pnpm reads). */
type Entries = ReadonlyArray<Entry> | Problem

const duplicateProblem = (offset: number | undefined): Problem => ({ offset, reason: "Map keys must be unique", kind: "duplicate-key" })

/** What a merge key's value brings in, in order: one node, or each of a list; all mappings once aliasProblem finds none. */
const mergedNodes = (source: Source, pair: Pair): ReadonlyArray<Written> => {
  const value = resolved(source, partOf(pair, "value"))
  return isSeq(value) ? itemsOf(value).map((item) => resolved(source, item)) : [value]
}

/** What tells an entry from the others in its mapping: its key's text, or its pair for a key that isn't a name. */
type Id = string | Pair

const idOf = ({ key, pair }: Entry): Id => key ?? pair

/** Brings in a merge key's mappings, each key unless one already holds it; why one can't be, if so. */
const merge = (source: Source, { entries, merged }: Target, pair: Pair): Problem | undefined => {
  for (const map of new Set(mergedNodes(source, pair).filter((node) => isMap(node)).filter((map) => !merged.has(map)))) {
    const inner = entriesOf(source, map)
    if (isProblem(inner)) {
      return inner
    }
    merged.add(map)
    source.brought += inner.length
    if (source.brought > MAX_BROUGHT_KEYS) {
      return { offset: pairOffset(pair), reason: TOO_MANY_MERGED, kind: "alias-limit" }
    }
    for (const entry of inner.filter((each) => !entries.has(idOf(each)))) {
      entries.set(idOf(entry), entry)
    }
  }
  return undefined
}

/** A mapping's entries as they are read, the keys written in it, and the mappings merged into it, each brought in once. */
interface Target {
  readonly entries: Map<Id, Entry>
  readonly own: Set<Id>
  readonly merged: Set<YAMLMap>
}

/**
 * Puts a key written in the mapping in place: in a merged key's place when it replaces one (a Map keeps the place of a
 * key it holds), else at the end; a problem if the mapping already wrote a key with its text.
 */
const place = ({ entries, own }: Target, entry: Entry): Problem | undefined => {
  const id = idOf(entry)
  if (own.has(id)) {
    return duplicateProblem(pairOffset(entry.pair))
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
  const known = source.entries.get(map)
  if (known !== undefined) {
    return known
  }
  const target: Target = { entries: new Map(), own: new Set(), merged: new Set() }
  for (const pair of map.items) {
    const key = partOf(pair, "key")
    const problem = isMergeKey(key) ? merge(source, target, pair) : place(target, { key: keyOf(source, key), pair })
    if (problem !== undefined) {
      return problem
    }
  }
  const read = [...target.entries.values()]
  source.entries.set(map, read)
  return read
}

const pairOffset = (pair: Pair): number | undefined => offsetOf(partOf(pair, "key")) ?? offsetOf(partOf(pair, "value"))

/** A key's text, as pnpm reads it (a number key is its digits); undefined for a key that isn't a scalar. */
const keyOf = (source: Source, key: Written): string | undefined => {
  const node = resolved(source, key)
  return isScalar(node) && isKeyText(node.value) ? String(node.value) : undefined
}

/** A value pnpm reads as no packages: none, null or "". It refuses the other falsy ones, false and 0. */
const isBlank = (node: Written): boolean => node === undefined || (isScalar(node) && (node.value === null || node.value === ""))

/** A value pnpm reads as no overrides: none, or any falsy one (null, "", false, 0, .nan). */
const isFalsy = (node: Written): boolean => node === undefined || (isScalar(node) && !node.value)

/** One packages: glob, or the entry's own line unreadable when it isn't a non-empty string, as pnpm requires. */
const globOf = (source: Source, item: Written): Glob | Unreadable => {
  const node = resolved(source, item)
  return isScalar(node) && isText(node.value) && node.value !== ""
    ? { glob: node.value, line: lineAt(source, offsetOf(node)) }
    : unreadableAt(source, "packages", { offset: offsetOf(item), reason: "this packages: entry isn't a glob string", kind: "not-a-glob" })
}

/**
 * The packages: globs. A value that isn't a list is unreadable at the key's line, and each entry that isn't a glob at its
 * own; either way pnpm refuses the file, so no glob is read.
 */
const packagesOf = (source: Source, pair: Pair | undefined): Pick<Workspace, "packages" | "unreadable"> => {
  const value = pair === undefined ? undefined : resolved(source, partOf(pair, "value"))
  if (pair === undefined || isBlank(value)) {
    return { packages: [], unreadable: [] }
  }
  if (!isSeq(value)) {
    const problem: Problem = { offset: offsetOf(partOf(pair, "key")), reason: "packages: isn't a list of globs", kind: "not-globs" }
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
  if (pair === undefined || isFalsy(value)) {
    return { overrides: [], unreadable: [] }
  }
  if (!isMap(value)) {
    return { overrides: [], unreadable: [entryAt(source, offsetOf(partOf(pair, "key")))] }
  }
  const entries = entriesOf(source, value)
  if (isProblem(entries)) {
    return entries
  }
  const read = entries.map((entry) => overrideOf(source, entry))
  return {
    overrides: read.filter((entry): entry is Override => "spec" in entry),
    unreadable: read.filter((entry): entry is Unreadable => "scope" in entry)
  }
}

/** The first alias that names no anchor before it, if any: invalid YAML, as pnpm reads it. */
const unresolvedProblem = ({ targets }: Source): Problem | undefined => {
  const alias = [...targets].find(([, node]) => node === undefined)?.[0]
  return alias && { offset: offsetOf(alias), reason: `Unresolved alias (the anchor must be set before the alias): ${alias.source}`, kind: "parse" }
}

const PAST_LIMIT = "its aliases and merge keys take more than 10 000 resolutions"

/**
 * Why a merge key can't be followed, if it can't: it brings in a collection it sits in (whose range holds the key), which
 * never ends and so is past any limit, or something that isn't a mapping (invalid YAML, as pnpm reads it).
 */
const mergeProblem = (source: Source, pair: Pair): Problem | undefined => {
  const brought = mergedNodes(source, pair)
  const offset = pairOffset(pair) ?? 0
  if (brought.some((node) => isCollection(node) && node.range && node.range[0] <= offset && offset < node.range[1])) {
    return { offset, reason: PAST_LIMIT, kind: "alias-limit" }
  }
  return brought.every((node) => isMap(node)) ? undefined : { offset, reason: "Merge sources must be maps or map aliases", kind: "parse" }
}

/** The tag of an ordered map: a list of pairs, no key twice. */
const ORDERED_MAP = "tag:yaml.org,2002:omap"

/**
 * An ordered map that holds a key twice once its aliases are followed, if so: invalid YAML, as pnpm reads it. The parser
 * compares only the keys written out.
 */
const orderedMapProblem = (source: Source, { items }: YAMLSeq): Problem | undefined => {
  const keys = items.map((item) => {
    const key = isPair(item) ? resolved(source, partOf(item, "key")) : undefined
    return isScalar(key) ? key.value : key
  })
  const problem: Problem = { offset: undefined, reason: "Ordered maps must not include duplicate keys", kind: "parse" }
  return new Set(keys).size < keys.length ? problem : undefined
}

/** More alias resolutions than the limit, if so, at the first alias past it. */
const limitProblem = ({ pastLimit }: Source): Problem | undefined =>
  pastLimit === undefined ? undefined : { offset: offsetOf(pastLimit), reason: PAST_LIMIT, kind: "alias-limit" }

/**
 * Why aliases and merge keys can't be followed, if they can't: the limit first, since no alias past it has a target.
 * With none, each merge key brings in mappings, and ends.
 */
const aliasProblem = (source: Source): Problem | undefined =>
  unresolvedProblem(source) ??
  limitProblem(source) ??
  source.merges.map((pair) => mergeProblem(source, pair)).find((problem) => problem !== undefined) ??
  source.ordered.map((seq) => orderedMapProblem(source, seq)).find((problem) => problem !== undefined)

/**
 * The reason a file is refused when the parser, or a walk over what it read, runs out of stack, or when tooDeepAt finds too
 * many flow lists and mappings open to parse it.
 */
export const TOO_DEEP = "it is nested too deep to read"

/**
 * What a parser error says. Running out of stack has a code of its own in a list or mapping, but inside a value it is a
 * tag that can't be resolved, told apart only by the engine's message.
 */
const reasonOf = ({ code, message }: YAMLParseError): string =>
  code === "RESOURCE_EXHAUSTION" || message === "Maximum call stack size exceeded" ? TOO_DEEP : message

/**
 * Why the document can't be read at all, if it can't: a parser error (a second document included) or a key twice,
 * whichever comes first in the file, then aliases.
 */
const documentProblem = (source: Source): Problem | undefined => {
  const error = source.doc.errors[0]
  if (source.repeated < (error?.pos[0] ?? Infinity)) {
    return duplicateProblem(source.repeated)
  }
  if (error?.code === "MULTIPLE_DOCS") {
    return { offset: error.pos[0], reason: "a second document starts here", kind: "second-document" }
  }
  return error === undefined ? aliasProblem(source) : { offset: error.pos[0], reason: reasonOf(error), kind: "parse" }
}

/** The top level's entries by key, or why they can't be read: a key written twice, or a key that isn't a name. */
const topLevel = (source: Source, top: YAMLMap): ReadonlyMap<string, Pair> | Problem => {
  const read = entriesOf(source, top)
  if (isProblem(read)) {
    return read
  }
  const unnamed = read.find((entry) => entry.key === undefined)
  if (unnamed !== undefined) {
    return { offset: pairOffset(unnamed.pair), reason: "a key here isn't a name (it is a list or a mapping)", kind: "unnamed-key" }
  }
  return new Map(read.map((entry) => [entry.key ?? "", entry.pair]))
}

/** The source: the document as the yaml package parses it, and what the walk finds. */
const sourceOf = (text: string, read: Text): Source => {
  const doc = documentOf(text, read.counter)
  return { ...read, doc, entries: new Map(), brought: 0, ...find(doc) }
}

/**
 * The offset at which the node each alias names starts, in document order; undefined for an alias that names none. It
 * exists for the test that aliases name what pnpm's parser has them name (spec/testing): workspace() shows a target only
 * through what it brings in, where one wrong target can hide behind another's keys.
 */
export const aliasOffsets = (text: string): ReadonlyArray<number | undefined> =>
  [...sourceOf(text, { lines: [], counter: new LineCounter() }).targets.values()].map(offsetOf)

/** What the text holds, or why it can't be read. */
const contentsOf = (text: string, read: Text): Workspace => {
  const source = sourceOf(text, read)
  const problem = documentProblem(source)
  if (problem !== undefined) {
    return documentUnreadable(source, problem)
  }
  const top = resolved(source, source.doc.contents ?? undefined)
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
  return { ...packages, ...overrides, unreadable: [...packages.unreadable, ...overrides.unreadable] }
}

/**
 * Reads a pnpm-workspace.yaml as pnpm does (YAML 1.2 with merge keys). Invalid YAML, a second document, an alias or
 * merge key that can't be followed, a top level that isn't a mapping, a top-level key that isn't a name, or a key
 * written twice (at the top level or in overrides:) makes the whole document unreadable at its line; then nothing else
 * is read. A packages: that isn't a list, or an entry of it that isn't a non-empty string, is unreadable at its line,
 * and overrides are still read; overrides: that isn't a mapping, or an override whose key isn't a name or whose value
 * isn't a string, is an unreadable entry. An empty packages: (null or "") or an empty or falsy overrides: is absent, as
 * pnpm reads it. A lone CR ends a line, as pnpm reads it. Reading takes time in line with the file's size, whatever its
 * shape. A file over MAX_WORKSPACE_LENGTH characters isn't parsed: it is the whole document unreadable, on line 1. Nor is
 * one with more flow lists and mappings open at once than tooDeepAt allows: that is at the line of the bracket too many.
 * Any other is parsed, and the parser's errors carry no stack traces, so a file full of them costs not much more than a
 * valid one.
 */
export const workspace = (written: string): Workspace => {
  if (written.length > MAX_WORKSPACE_LENGTH) {
    const firstLine: Text = { lines: written.split(/[\r\n]/u, 1), counter: new LineCounter() }
    return documentUnreadable(firstLine, { offset: undefined, reason: TOO_LONG, kind: "parse" })
  }
  const text = written.replaceAll(/\r(?!\n)/gu, "\n")
  const read: Text = { lines: text.replace(/^﻿/u, "").split(/\r?\n/u), counter: new LineCounter() }
  const deep = tooDeepAt(text)
  if (deep !== undefined) {
    // By its line, since the counter gets its lines from the parser, which doesn't run.
    const refusal: Unreadable = { ...entryOn(read, deep), scope: "document", reason: TOO_DEEP, kind: "parse" }
    return { packages: [], overrides: [], unreadable: [refusal] }
  }
  try {
    return contentsOf(text, read)
  } catch (error) {
    if (error instanceof RangeError) {
      return documentUnreadable(read, { offset: undefined, reason: TOO_DEEP, kind: "parse" })
    }
    throw error
  }
}
