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
