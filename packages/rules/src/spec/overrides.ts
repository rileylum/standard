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

/** An overrides entry the YAML reader can't read, so it can't tell what the entry installs. */
interface Unreadable {
  readonly line: number
  readonly text: string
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
/** The top-level overrides key, and what follows it on its line. */
const TOP = /^(?<quote>["']?)overrides\k<quote>\s*:(?<rest>.*)$/u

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
    unreadable: read.filter(({ entry }) => entry === undefined).map(({ number, text }) => ({ line: number, text }))
  }
}

/**
 * The overrides in a pnpm-workspace.yaml: the block mapping under its top-level overrides key, one `name: spec` per
 * line. It reads only that form and fails closed: any other line in the block (flow style, a nested mapping, an
 * anchor, a multi-line value) is unreadable, so the pin check reports it instead of passing it unread.
 */
export const workspaceOverrides = (text: string): WorkspaceOverrides => {
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex((line) => TOP.test(line))
  const rest = (TOP.exec(lines[start] ?? "")?.groups?.["rest"] ?? "").replace(/(?:^|\s)#.*$/u, "").trim()
  if (start === -1 || rest === "{}") {
    return NONE
  }
  return rest === "" ? readBlock(lines, start + 1) : { overrides: [], unreadable: [{ line: start + 1, text: (lines[start] ?? "").trim() }] }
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
