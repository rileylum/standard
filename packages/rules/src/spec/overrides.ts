import { Data } from "effect"
import { isKeyRange, isNonSemver, isRange, isRelease, isVersion, satisfies } from "./range.ts"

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

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const

/** A package.json field that declares a package, and its spec there. */
export interface Declaration {
  readonly field: (typeof FIELDS)[number]
  readonly spec: string
}

/** A root package.json's dependency fields. */
type Dependencies = { readonly [Field in Declaration["field"]]?: Readonly<Record<string, string>> }

/** Every field of a root package.json that declares name, peerDependencies last. */
export const declarationsOf = (manifest: Dependencies, name: string): ReadonlyArray<Declaration> =>
  FIELDS.flatMap((field) => {
    const spec = manifest[field]?.[name]
    return spec === undefined ? [] : [{ field, spec }]
  })

/** Where a JSON key's `"key":` starts in text, at or after from; -1 when it isn't there. */
const keyAt = (text: string, key: string, from: number): number => {
  const quoted = JSON.stringify(key)
  for (let at = text.indexOf(quoted, from); at !== -1; at = text.indexOf(quoted, at + 1)) {
    if (/^\s*:/u.test(text.slice(at + quoted.length))) {
      return at
    }
  }
  return -1
}

/** The 1-based line of the last key of path, each key looked for after the one before; undefined when one isn't found. */
const lineOf = (text: string, path: ReadonlyArray<string>): number | undefined => {
  let at = 0
  for (const key of path) {
    at = keyAt(text, key, at)
    if (at === -1) {
      return undefined
    }
  }
  return text.slice(0, at).split("\n").length
}

/**
 * One of effectiveOverrides' list with where it is written, given package.json's text:
 * `package.json:14 pnpm.overrides "<key>": "<value>"`, or `pnpm-workspace.yaml:2 "<key>": "<value>"`.
 */
export const describeOverride = (text: string, manifest: ManifestOverrides) => ({ key, line, spec }: Override): string => {
  const entry = `${JSON.stringify(key)}: ${JSON.stringify(spec)}`
  // pnpm.overrides wins a key both name, and neither map has any when the workspace's overrides are the ones read.
  const field = Object.hasOwn(manifest.pnpm?.overrides ?? {}, key)
    ? ["pnpm", "overrides"]
    : Object.hasOwn(manifest.resolutions ?? {}, key)
    ? ["resolutions"]
    : undefined
  const at = field === undefined ? line : lineOf(text, [...field, key])
  const where = `${field === undefined ? "pnpm-workspace.yaml" : "package.json"}${at === undefined ? "" : `:${at}`}`
  return field === undefined ? `${where} ${entry}` : `${where} ${field.join(".")} ${entry}`
}

/**
 * What pnpm installs for a package, from the overrides that apply to it at the root (R18).
 * - Declared: the declared spec: no override applies, or all that do say it (or $<name>).
 * - Overridden: every override that applies gives this one spec.
 * - Unknown: check can't tell whether an override applies (selector), what it stands for (reference), which of several
 *   values pnpm picks (several), or, where they remove the package (removed), which version still runs. applying holds
 *   the overrides the reason is about, in input order.
 */
export type Installed<O extends Override> = Data.TaggedEnum<{
  Declared: Record<never, never>
  Overridden: { readonly spec: string }
  Unknown: {
    readonly reason: "several" | "selector" | "reference" | "removed"
    readonly applying: ReadonlyArray<O>
  }
}>
interface InstalledDef extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Installed<this["A"] & Override>
}
export const Installed = Data.taggedEnum<InstalledDef>()

/** The root package, as a parent> part names it. */
interface Root {
  readonly name?: string
  readonly version?: string
}

/** Whether pnpm applies an override; unsure when check can't tell. */
type Match = "yes" | "no" | "unsure"

/**
 * Whether an @<range> selector takes a dependency declared as `declared`. pnpm 10.32.1 asks whether the two ranges
 * intersect: for a release that is whether it lies in the selector, and a git url, workspace: or npm: spec or a tag such
 * as latest is no range, so only the same text matches it. A declared range or prerelease, or a declared spec or a
 * selector check can't read, is unsure.
 */
const selectorMatch = (selector: string | undefined, declared: string): Match => {
  if (selector === undefined || selector === "" || selector === declared) {
    return "yes"
  }
  if (isNonSemver(declared)) {
    return "no"
  }
  // pnpm may read a declared range check can't, so "no" would hide an override it may apply.
  if (!isRange(declared) || !isKeyRange(selector) || !isRelease(declared)) {
    return "unsure"
  }
  return satisfies(declared, selector) ? "yes" : "no"
}

/** Whether a key's parent> part, if it has one, is the root package: its name, at a version in any range given. */
const parentMatch = (key: string, root: Root): Match => {
  const end = parentEnd(key)
  if (end === -1) {
    return "yes"
  }
  const parent = key.slice(0, end)
  if (overriddenName(parent) !== root.name) {
    return "no"
  }
  const range = selectorOf(parent)
  if (range === undefined || range === "") {
    return "yes"
  }
  // pnpm reads the root's version with node-semver's strict parser: one it can't read, or none, is in no range.
  if (root.version === undefined || !isVersion(root.version)) {
    return "no"
  }
  if (!isKeyRange(range) || !isRange(root.version) || !isRelease(root.version)) {
    return "unsure"
  }
  return satisfies(root.version, range) ? "yes" : "no"
}

/** How each part of an override's key matches: its parent> the root, and its selector the declared spec. */
const partsOf = ({ key }: Override, declared: string, root: Root) => ({
  parent: parentMatch(key, root),
  selector: selectorMatch(selectorOf(key), declared)
})

const matchOf = (override: Override, declared: string, root: Root): Match => {
  const { parent, selector } = partsOf(override, declared, root)
  if (parent === "no" || selector === "no") {
    return "no"
  }
  return parent === "unsure" || selector === "unsure" ? "unsure" : "yes"
}

/**
 * An Unknown's overrides, by what its fix has to change: those whose parent range check can't match against the root's
 * version, then the rest. One whose selector check can't match either is in both.
 */
export const splitUnsure = <O extends Override>(
  applying: ReadonlyArray<O>,
  root: Root,
  declared: string
): readonly [byParent: ReadonlyArray<O>, others: ReadonlyArray<O>] => [
  applying.filter((override) => partsOf(override, declared, root).parent === "unsure"),
  applying.filter((override) => {
    const { parent, selector } = partsOf(override, declared, root)
    return parent !== "unsure" || selector === "unsure"
  })
]

/** Whether an override's value stands for a spec written elsewhere: another package's ($<name>), or a catalog's. */
const isReference = (spec: string, own: string): boolean => (spec.startsWith("$") && spec !== own) || spec.startsWith("catalog:")

/**
 * What pnpm installs for name at the root, given its declared spec there and the overrides pnpm reads. Those keyed
 * under the root (<root>>name) come first: pnpm 10.32.1 reads the others only when none of them applies. When several
 * apply with different values, it picks one by the order an inconsistent sort leaves them in, which check doesn't guess.
 */
export const installed = <O extends Override>(
  overrides: ReadonlyArray<O>,
  name: string,
  declared: string,
  root: Root
): Installed<O> => {
  const own = `$${name}`
  const candidates = overrides.filter((override) => override.name === name && matchOf(override, declared, root) !== "no")
  const underRoot = candidates.filter(({ key }) => parentEnd(key) !== -1)
  const applying = underRoot.length > 0 ? underRoot : candidates
  const unsure = applying.filter((override) => matchOf(override, declared, root) === "unsure")
  if (unsure.length > 0) {
    return Installed.Unknown({ reason: "selector", applying: unsure })
  }
  const references = applying.filter(({ spec }) => isReference(spec, own))
  if (references.length > 0) {
    return Installed.Unknown({ reason: "reference", applying: references })
  }
  const [spec = declared, ...others] = new Set(applying.map((override) => (override.spec === own ? declared : override.spec)))
  if (others.length > 0) {
    return Installed.Unknown({ reason: "several", applying })
  }
  if (spec === "-") {
    return Installed.Unknown({ reason: "removed", applying })
  }
  return spec === declared ? Installed.Declared() : Installed.Overridden({ spec })
}

/**
 * The overrides through which pnpm may install name from the root's peerDependencies, not at `installs`, the spec that
 * its `declared` one in another field gives. pnpm 10.32.1 installs a peer range only when no other field has the
 * package. But it overrides that range too, and puts a value that is no range or workspace: spec (a git spec, say) in
 * dependencies, which win over devDependencies and lose to optionalDependencies.
 */
export const peerOverrides = <O extends Override>(
  overrides: ReadonlyArray<O>,
  name: string,
  { declared, installs }: { readonly declared: string; readonly installs: string },
  root: Root & Dependencies
): ReadonlyArray<O> => {
  const peer = root.peerDependencies?.[name]
  if (peer === undefined || root.optionalDependencies?.[name] !== undefined) {
    return []
  }
  const reaching = overrides.filter((override) => override.name === name && matchOf(override, peer, root) !== "no")
  const underRoot = reaching.filter(({ key }) => parentEnd(key) !== -1)
  const tried = underRoot.some((override) => matchOf(override, peer, root) === "yes") ? underRoot : reaching
  return tried.filter(({ spec }) => {
    const value = spec === `$${name}` ? declared : spec
    return value !== installs && value !== "-" && !value.startsWith("workspace:") && !isKeyRange(value)
  })
}
