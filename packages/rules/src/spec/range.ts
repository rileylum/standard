/**
 * npm semver ranges, as far as pnpm's override selectors need them: whether an exact version lies in a range. pnpm
 * applies `name@<range>` to a dependency whose declared spec intersects the range; for an exact declared version that
 * is whether the version lies in it. Prereleases compare by their order alone, which isn't node-semver's rule for them,
 * so only a release (isRelease) is matched against a range.
 */

/** A prerelease identifier as written: digits compare as numbers, anything else as text. */
type Identifier = string
interface Version {
  readonly core: readonly [number, number, number]
  readonly pre: ReadonlyArray<Identifier>
}
type Op = "<" | "<=" | ">" | ">=" | "="
interface Comparator {
  readonly op: Op
  readonly version: Version
}

/** node-semver's MAX_LENGTH: it reads no version longer than this, so neither does check, nor a key's range (isKeyRange). */
const MAX_LENGTH = 256

const FULL = /^[=v\s]*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u
const PARTIAL = /^v?(\d+|[xX*])?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u

const identifiers = (pre: string | undefined): ReadonlyArray<Identifier> => (pre === undefined ? [] : pre.split("."))

const version = (major: number, minor: number, patch: number, pre: ReadonlyArray<Identifier> = []): Version => ({
  core: [major, minor, patch],
  pre
})

/** The lowest prerelease of a version: below every prerelease of it, as node-semver writes upper bounds (<2.0.0-0). */
const floor = (major: number, minor: number, patch: number): Version => version(major, minor, patch, ["0"])

/** An exact version, as a declared spec or a selector writes it (1.2.3, =1.2.3, v1.2.3-rc.1). */
const parseVersion = (text: string): Version | undefined => {
  const match = text.length > MAX_LENGTH ? null : FULL.exec(text.trim())
  return match === null ? undefined : version(Number(match[1]), Number(match[2]), Number(match[3]), identifiers(match[4]))
}

const NUMERIC = /^\d+$/u

/** Numeric identifiers compare as numbers and sort before alphanumeric ones, which compare as text. */
const compareIdentifier = (a: Identifier, b: Identifier): number => {
  const [numberA, numberB] = [NUMERIC.test(a), NUMERIC.test(b)]
  if (numberA && numberB) {
    return Number(a) - Number(b)
  }
  if (numberA !== numberB) {
    return numberA ? -1 : 1
  }
  return a < b ? -1 : a > b ? 1 : 0
}

const comparePre = (a: ReadonlyArray<Identifier>, b: ReadonlyArray<Identifier>): number => {
  if (a.length === 0 || b.length === 0) {
    return b.length - a.length
  }
  for (let at = 0; at < Math.min(a.length, b.length); at += 1) {
    const order = compareIdentifier(a[at] ?? "0", b[at] ?? "0")
    if (order !== 0) {
      return order
    }
  }
  return a.length - b.length
}

const compare = (a: Version, b: Version): number =>
  a.core[0] - b.core[0] || a.core[1] - b.core[1] || a.core[2] - b.core[2] || comparePre(a.pre, b.pre)

const holds = ({ op, version: bound }: Comparator, candidate: Version): boolean => {
  const order = compare(candidate, bound)
  switch (op) {
    case "<":
      return order < 0
    case "<=":
      return order <= 0
    case ">":
      return order > 0
    case ">=":
      return order >= 0
    case "=":
      return order === 0
  }
}

/** A partial version: its numbers up to the first wildcard or missing part. */
interface Partial {
  readonly parts: ReadonlyArray<number>
  readonly pre: ReadonlyArray<Identifier>
}

const parsePartial = (text: string): Partial | undefined => {
  const match = PARTIAL.exec(text)
  if (match === null) {
    return undefined
  }
  const raw = [match[1], match[2], match[3]]
  const wild = raw.findIndex((part) => part === undefined || !/^\d+$/u.test(part))
  const parts = raw.slice(0, wild === -1 ? 3 : wild).map(Number)
  return { parts, pre: parts.length === 3 ? identifiers(match[4]) : [] }
}

/** The first version above every version the partial covers: 1.2 → 1.3.0-0, 1 → 2.0.0-0. */
const above = ([major = 0, minor = 0]: ReadonlyArray<number>, size: number): Version =>
  size === 1 ? floor(major + 1, 0, 0) : floor(major, minor + 1, 0)

const lowest = ({ parts: [major = 0, minor = 0, patch = 0], pre }: Partial): Version => version(major, minor, patch, pre)

/** The upper bound of a caret range: the next change in its leftmost non-zero part. */
const caretTop = ({ parts }: Partial): Version => {
  const [major = 0, minor = 0, patch = 0] = parts
  if (major > 0 || parts.length === 1) {
    return floor(major + 1, 0, 0)
  }
  if (minor > 0 || parts.length === 2) {
    return floor(0, minor + 1, 0)
  }
  return floor(0, 0, patch + 1)
}

const within = (low: Version, high: Version): ReadonlyArray<Comparator> => [{ op: ">=", version: low }, { op: "<", version: high }]

/** The version after every one the partial covers, as a release: >1.2 is >=1.3.0. */
const nextRelease = (parts: ReadonlyArray<number>, size: number): Version => version(...above(parts, size).core)

type Expand = (partial: Partial, size: number) => ReadonlyArray<Comparator>

const tilde: Expand = (partial, size) => within(lowest(partial), above(partial.parts, Math.min(size, 2)))
const equal: Expand = (partial, size) =>
  size === 3 ? [{ op: "=", version: lowest(partial) }] : within(lowest(partial), above(partial.parts, size))

/** What each operator says about a partial version that has at least a major part, as comparators. */
const OPERATORS = new Map<string, Expand>([
  ["^", (partial) => within(lowest(partial), caretTop(partial))],
  ["~", tilde],
  ["~>", tilde],
  [">", (partial, size) =>
    size === 3 ? [{ op: ">", version: lowest(partial) }] : [{ op: ">=", version: nextRelease(partial.parts, size) }]],
  [">=", (partial) => [{ op: ">=", version: lowest(partial) }]],
  ["<", (partial, size) =>
    [{ op: "<", version: size === 3 ? lowest(partial) : floor(partial.parts[0] ?? 0, partial.parts[1] ?? 0, 0) }]],
  ["<=", (partial, size) =>
    size === 3 ? [{ op: "<=", version: lowest(partial) }] : [{ op: "<", version: above(partial.parts, size) }]],
  ["=", equal],
  ["", equal]
])

/** What one operator and partial version say, as comparators; [] is any version. */
const comparatorsOf = (op: string, partial: Partial): ReadonlyArray<Comparator> => {
  const size = partial.parts.length
  if (size === 0) {
    // A bare wildcard: any version, except that nothing is below or above every version.
    return op === "<" || op === ">" ? [{ op: "<", version: floor(0, 0, 0) }] : []
  }
  return OPERATORS.get(op)?.(partial, size) ?? []
}

const TOKEN = /^(<=|>=|<|>|=|\^|~>|~)?(.*)$/u

/** One space-separated set of comparators, all of which must hold; undefined when it isn't a valid range. */
const parseSet = (text: string): ReadonlyArray<Comparator> | undefined => {
  const hyphen = /^(\S+)\s+-\s+(\S+)$/u.exec(text)
  if (hyphen !== null) {
    const [low, high] = [parsePartial(hyphen[1] ?? ""), parsePartial(hyphen[2] ?? "")]
    if (low === undefined || high === undefined) {
      return undefined
    }
    return [...comparatorsOf(">=", low), ...comparatorsOf("<=", high)]
  }
  const tokens = text.replaceAll(/(<=|>=|<|>|=|\^|~>?)\s+/gu, "$1").split(/\s+/u).filter((token) => token.length > 0)
  const sets = tokens.map((token) => {
    const [, op = "", rest = ""] = TOKEN.exec(token) ?? []
    const partial = parsePartial(rest)
    return partial === undefined || (rest === "" && op !== "") ? undefined : comparatorsOf(op, partial)
  })
  return sets.some((set) => set === undefined) ? undefined : sets.flatMap((set) => set ?? [])
}

/**
 * Whether the exact version lies in the range, which may use ||, hyphens, x-ranges, ^, ~ and comparators. A version or
 * range that isn't valid semver matches nothing, as pnpm matches no selector it can't read.
 */
export const satisfies = (exact: string, range: string): boolean => {
  const candidate = parseVersion(exact)
  if (candidate === undefined) {
    return false
  }
  const sets = range.split("||").map((alternative) => parseSet(alternative.trim()))
  if (sets.some((set) => set === undefined)) {
    return false
  }
  return sets.some((set) => (set ?? []).every((comparator) => holds(comparator, candidate)))
}

/** Whether a spec is one exact version without a prerelease, which is all a selector can be matched against here. */
export const isRelease = (spec: string): boolean => parseVersion(spec)?.pre.length === 0

/** A letters-only word (latest, next-canary), except x after any number of v's, which node-semver reads as a wildcard. */
const WORD = /^(?!v*[xX]$)[A-Za-z][A-Za-z_-]*$/u

/**
 * Whether a spec is surely no semver range: it has a : or a /, which no range has (a git or other url, org/repo, npm:,
 * workspace:, file:, link:, catalog:), or it is a dist-tag without a digit. A spec that is neither this nor isRange may
 * be a range only node-semver reads (^=1.2.3, 1+b, a 16-digit part).
 */
export const isNonSemver = (spec: string): boolean => /[:/]/u.test(spec) || WORD.test(spec)

const PART = String.raw`(?:0|[1-9]\d{0,14}|[xX*])`
const IDENTIFIER = String.raw`(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)`
const SUFFIX = String.raw`(?:-${IDENTIFIER}(?:\.${IDENTIFIER})*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?`
/** A full or partial version node-semver reads too: no leading zero, no empty part, a suffix only after three parts. */
const PLAIN = new RegExp(String.raw`^v?${PART}(?:\.${PART}(?:\.${PART}${SUFFIX})?)?$`, "u")
const NUMBER = String.raw`(0|[1-9]\d*)`
const STRICT = new RegExp(String.raw`^v?${NUMBER}\.${NUMBER}\.${NUMBER}${SUFFIX}$`, "u")

/**
 * Whether node-semver's strict parser reads the text as a version, which is how pnpm reads a package's own: v1.2.3 is
 * one; =1.2.3 isn't, though it is a range, nor is 1.2, or one with a part over 2^53 - 1.
 */
export const isVersion = (text: string): boolean => {
  const [, ...parts] = (text.length > MAX_LENGTH ? null : STRICT.exec(text.trim())) ?? []
  return parts.length > 0 && parts.every((part) => Number(part) <= Number.MAX_SAFE_INTEGER)
}

/**
 * Whether the spec is a semver range that check reads as pnpm does. Stricter than node-semver at the edges (^=1.2.3 is
 * a range there and not here), and looser only in taking a version of any length. A range of any length is one, as in
 * node-semver. One it refuses may still be a range to pnpm, unless isNonSemver.
 */
export const isRange = (spec: string): boolean =>
  spec.split("||").every((alternative) =>
    parseSet(alternative.trim()) !== undefined &&
    // parseSet reads "> =1" as ">=1"; node-semver refuses it.
    !/[<>=^~]\s+[<>=^~]/u.test(alternative) &&
    alternative.split(/[\s<>=^~]+/u).every((part) => part === "" || part === "-" || PLAIN.test(part))
  )

/**
 * Whether check reads a range in an override's key, a selector's or a parent's: one of up to MAX_LENGTH characters.
 * Never looser than node-semver, as a selector that only check could read would be a silent wrong guess.
 */
export const isKeyRange = (range: string): boolean => range.length <= MAX_LENGTH && isRange(range)
