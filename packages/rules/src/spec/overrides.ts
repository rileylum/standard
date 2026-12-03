import { Option, Schema } from "effect"
import { isExactVersion, satisfies } from "./range.ts"

/**
 * pnpm overrides, which replace a dependency's spec for the whole install: what they say, and which of them pnpm
 * applies. The pin check holds them to the rules a declared spec meets, and the growth check reads the standard's
 * version through them (R18).
 */

/** One override: its key as written (a name, maybe @<range>, maybe after parent>), the package it overrides, its spec. */
export interface Override {
  readonly key: string
  readonly name: string
  readonly spec: string
  /** Its 1-based line, when the reader that found it knows it. */
  readonly line?: number
}

/**
 * A line the YAML reader can't read: an entry of the overrides block, so it can't tell what the entry installs; or a
 * line of the document's top level, so it can't tell whether the file overrides anything at all.
 */
interface Unreadable {
  readonly line: number
  readonly text: string
  readonly scope: "entry" | "document"
}

/**
 * Where an override key's parent part ends, as pnpm reads keys: at the first > that follows a character other than a
 * space, | or @, so the > of a range (x@>=1, x@<2 || >3) isn't one. -1 when the key has no parent.
 */
const parentEnd = (key: string): number => {
  const at = key.search(/[^ |@]>/u)
  return at === -1 ? -1 : at + 1
}

/** The package part of a key, after any parent>: name, maybe with an @<range> selector. */
const targetOf = (key: string): string => {
  const end = parentEnd(key)
  return end === -1 ? key : key.slice(end + 1)
}

/** The package an override key overrides: the part after any parent>, without an @<range> selector. */
export const overriddenName = (key: string): string => {
  const target = targetOf(key)
  const at = target.indexOf("@", 1)
  return at === -1 ? target : target.slice(0, at)
}

/** A key's @<range> selector (x@^1 → ^1), if it has one. */
const selectorOf = (key: string): string | undefined => {
  const target = targetOf(key)
  const at = target.indexOf("@", 1)
  return at === -1 ? undefined : target.slice(at + 1)
}

/** Overrides from a package.json map (pnpm.overrides, resolutions). */
export const fromRecord = (record: Readonly<Record<string, string>> | undefined): ReadonlyArray<Override> =>
  Object.entries(record ?? {}).map(([key, spec]) => ({ key, name: overriddenName(key), spec }))

/** A YAML scalar written as a key or value: double-quoted, single-quoted, or plain (a plain value may hold a # glued to text). */
const DOUBLE = String.raw`"(?:[^"\\]|\\.)*"`
const SINGLE = String.raw`'(?:[^']|'')*'`
const PLAIN_START = String.raw`[^\s"'#{}\[\],&*!|>%@\x60-]`
const PLAIN_KEY = String.raw`${PLAIN_START}[^\s:]*`
const PLAIN_VALUE = String.raw`(?:${PLAIN_START}|-(?=\S))(?:[^#:\s]|\s(?!#)|:(?=\S)|(?<!\s)#)*?`
/** One block mapping entry on its own line: key, colon, value, then maybe a comment. */
const ENTRY = new RegExp(
  `^(?<key>${DOUBLE}|${SINGLE}|${PLAIN_KEY})\\s*:\\s+(?<value>${DOUBLE}|${SINGLE}|${PLAIN_VALUE})\\s*(?:\\s#.*)?$`,
  "u"
)
/** A top-level key, then its colon and what follows it on the line. */
const TOP_KEY = new RegExp(`^(?<key>${DOUBLE}|${SINGLE}|${PLAIN_KEY})\\s*:(?<rest>(?:\\s.*)?)$`, "u")

/** A double-quoted scalar read as JSON, whose string escapes it shares for the specs and names overrides hold. */
const doubleQuoted = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

/** A scalar's text: quotes removed and escapes read; undefined when a double-quoted one isn't valid. */
const scalar = (written: string): string | undefined => {
  if (written.startsWith("'")) {
    return written.slice(1, -1).replaceAll("''", "'")
  }
  return written.startsWith("\"") ? Option.getOrUndefined(doubleQuoted(written)) : written
}

/** One overrides line read as an override, or undefined when it isn't a `key: value` entry this reader knows. */
const entryOf = (text: string, line: number): Override | undefined => {
  const groups = ENTRY.exec(text)?.groups
  const key = scalar(groups?.["key"] ?? "")
  const spec = scalar(groups?.["value"] ?? "")
  return key === undefined || spec === undefined || key === "" ? undefined : { key, name: overriddenName(key), spec, line }
}

/** What a pnpm-workspace.yaml's overrides hold: the entries read, and those the reader couldn't read. */
interface WorkspaceOverrides {
  readonly overrides: ReadonlyArray<Override>
  readonly unreadable: ReadonlyArray<Unreadable>
}

const NONE: WorkspaceOverrides = { overrides: [], unreadable: [] }

/** A line's leading whitespace. */
const leadOf = (line: string): string => /^\s*/u.exec(line)?.[0] ?? ""

/**
 * The entries of the block that starts at lines[first], up to the next top-level key. The first entry's indentation
 * is the block's; a line indented otherwise belongs to some nested value, so it's unreadable.
 */
const readBlock = (lines: ReadonlyArray<string>, first: number): WorkspaceOverrides => {
  const block = lines.slice(first)
  const end = block.findIndex((line) => !/^\s*(?:#.*)?$/u.test(line) && leadOf(line) === "")
  const entries = (end === -1 ? block : block.slice(0, end))
    .map((line, index) => ({ line, number: first + index + 1 }))
    .filter(({ line }) => !/^\s*(?:#.*)?$/u.test(line))
  const indent = leadOf(entries[0]?.line ?? "")
  const read = entries.map(({ line, number }) => ({
    number,
    text: line.trim(),
    entry: leadOf(line) === indent ? entryOf(line.trim(), number) : undefined
  }))
  return {
    overrides: read.flatMap(({ entry }) => (entry === undefined ? [] : [entry])),
    unreadable: read.filter(({ entry }) => entry === undefined).map(({ number, text }) => ({ line: number, text, scope: "entry" }))
  }
}

/** A line that holds nothing: blank, or only a comment. */
const isBlank = (line: string): boolean => /^\s*(?:#.*)?$/u.test(line)

/** A directive (%YAML), or a document start (---) or end (...), which YAML reads as markers, not content. */
const isMarker = (line: string): boolean => /^(?:%|(?:---|\.\.\.)(?:\s|$))/u.test(line)

/** A line of the document, with its 1-based number. */
interface Numbered {
  readonly line: string
  readonly number: number
}

const unreadableLine = ({ line, number }: Numbered, scope: Unreadable["scope"]): WorkspaceOverrides => ({
  overrides: [],
  unreadable: [{ line: number, text: line.trim(), scope }]
})

/**
 * The document's top-level keys: the unindented lines that aren't sequence items (packages:'s - a may be unindented
 * too), each with the key named; a key the reader can't name (an escape, a merge key, an alias, a tag) is undefined.
 */
const topKeys = (content: ReadonlyArray<Numbered>) =>
  content.flatMap((numbered) => {
    if (/^\s/u.test(numbered.line) || /^-(?:\s|$)/u.test(numbered.line)) {
      return []
    }
    const groups = TOP_KEY.exec(numbered.line)?.groups
    // A merge key (<<) brings in another mapping's keys, which may include overrides.
    const written = groups?.["key"]
    return [{ ...numbered, key: written === undefined || written === "<<" ? undefined : scalar(written), rest: groups?.["rest"] ?? "" }]
  })

/**
 * Whether the document is one block mapping at column 0 (after any markers and comments), the only top level the
 * reader can see every key of. A flow document, an indented one, or a second document is unreadable at that line.
 */
const notBlockMapping = (lines: ReadonlyArray<Numbered>): Numbered | undefined => {
  const first = lines.findIndex(({ line }) => !isBlank(line) && !isMarker(line))
  const head = lines[first]
  if (head === undefined) {
    return undefined
  }
  if (/^[\s{[]/u.test(head.line)) {
    return head
  }
  return lines.slice(first).find(({ line }) => /^---(?:\s|$)/u.test(line))
}

/**
 * What the top-level overrides key holds: nothing ({} or an empty value), a block mapping read entry by entry, or
 * anything else (a value on its line, a sequence), which is unreadable.
 */
const overridesAt = (lines: ReadonlyArray<Numbered>, top: Numbered & { readonly rest: string }): WorkspaceOverrides => {
  const rest = top.rest.replace(/(?:^|\s)#.*$/u, "").trim()
  if (rest === "{}") {
    return NONE
  }
  if (rest !== "") {
    return unreadableLine(top, "entry")
  }
  const next = lines.slice(top.number).find(({ line }) => !isBlank(line) && !/^\s/u.test(line))
  return next !== undefined && /^-(?:\s|$)/u.test(next.line)
    ? unreadableLine(next, "entry")
    : readBlock(lines.map(({ line }) => line), top.number)
}

/**
 * The overrides in a pnpm-workspace.yaml: the block mapping under its top-level overrides key, one `name: spec` per
 * line. It reads only that form and fails closed: a top level it can't see every key of (flow style, indented, a key
 * it can't name, overrides twice, a second document) or any other line in the block (flow style, a nested mapping, an
 * anchor, a multi-line value) is unreadable, so the pin check reports it instead of passing it unread.
 */
export const workspaceOverrides = (text: string): WorkspaceOverrides => {
  const lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u).map((line, index) => ({ line, number: index + 1 }))
  const odd = notBlockMapping(lines)
  if (odd !== undefined) {
    return unreadableLine(odd, "document")
  }
  const keys = topKeys(lines.filter(({ line }) => !isBlank(line) && !isMarker(line)))
  const unnamed = keys.find((key) => key.key === undefined)
  const named = keys.filter((key) => key.key === "overrides")
  if (unnamed !== undefined || named.length > 1) {
    return unreadableLine(unnamed ?? named[1] ?? { line: "", number: 1 }, "document")
  }
  const top = named[0]
  return top === undefined ? NONE : overridesAt(lines, top)
}

/** A root package.json's override fields, as pnpm reads them. */
interface ManifestOverrides {
  readonly pnpm?: { readonly overrides?: Readonly<Record<string, string>> }
  readonly resolutions?: Readonly<Record<string, string>>
}

/**
 * The overrides pnpm applies, as pnpm 10 does: package.json's resolutions and pnpm.overrides together (pnpm.overrides
 * wins a key both name); when those hold none, pnpm-workspace.yaml's overrides.
 */
export const effectiveOverrides = (
  manifest: ManifestOverrides,
  workspace: ReadonlyArray<Override>
): ReadonlyArray<Override> => {
  const fromManifest = fromRecord({ ...manifest.resolutions, ...manifest.pnpm?.overrides })
  return fromManifest.length > 0 ? fromManifest : workspace
}

/**
 * Whether pnpm applies an override with this @<range> selector to a dependency declared as `declared`: when the
 * selector is the declared spec as written, or the declared spec is one exact version that lies in the range. A git
 * url, workspace: or npm: spec is no semver range, so no other selector applies to it.
 */
const selectorApplies = (selector: string, declared: string): boolean =>
  selector === declared || (isExactVersion(declared) && satisfies(declared, selector))

/**
 * The spec name is installed from, given its declared spec and the overrides pnpm applies: an override of name
 * everywhere (no parent>) replaces it. One with an @<range> selector applies only when the declared spec matches the
 * selector, and then wins over the plain key, as pnpm picks the most specific; `$name` keeps the declared spec; `-`
 * removes the dependency, so there is none.
 */
export const installedSpec = (
  overrides: ReadonlyArray<Override>,
  name: string,
  declared: string
): string | undefined => {
  const everywhere = overrides.filter((override) => override.name === name && parentEnd(override.key) === -1)
  const selected = everywhere.find((candidate) => {
    const selector = selectorOf(candidate.key)
    return selector !== undefined && selectorApplies(selector, declared)
  })
  const override = selected ?? everywhere.find((candidate) => selectorOf(candidate.key) === undefined)
  if (override === undefined || override.spec.startsWith("$")) {
    return declared
  }
  return override.spec === "-" ? undefined : override.spec
}
