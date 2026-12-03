import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { generate, outputDir, readRegistry, sinceOnDisk } from "../../fallow/index.ts"
import { severities } from "../../src/acl/effect-tsgo/index.ts"
import { RULE_IDS } from "../../src/acl/fallow/index.ts"
import { decodePrintConfig, enabledRules, inheritedDocs } from "../../src/acl/oxlint/index.ts"
import { load } from "../../src/catalog/index.ts"
import { Files } from "../../src/platform/index.ts"

/**
 * Docs coverage: every rule id check can report, per engine, and the generated docs that would change if their
 * generators ran again. The tests beside this file assert that each id has a catalog entry and that no generated doc
 * is stale; P7 says an uncatalogued rule fails check, so these catch it before a consumer does.
 */

/** This package's folder, P/. */
const packageDir = fileURLToPath(new URL("../../", import.meta.url))
const docsDir = `${packageDir}docs`
const oxlintDocs = `${docsDir}/rules/oxlint`

/**
 * Every effect:<rule> that tsconfig/base.json reports (at error or warning), from @effect/tsgo's defaults in its
 * schema.json and the base tsconfig's overrides.
 */
export const effectRuleIds = severities.pipe(
  Effect.map((all) => [...all].flatMap(([rule, severity]) => (severity === "error" || severity === "warning" ? [rule] : [])))
)

/** Every oxlint:<plugin>/<rule> the preset enables, from `oxlint --print-config` output. */
export const oxlintRuleIds = (printConfig: string) =>
  decodePrintConfig(printConfig).pipe(Effect.map((config) => enabledRules(config).map((rule) => `oxlint:${rule}`)))

/** Every rule id acl/fallow can map fallow's output to. */
export const fallowRuleIds: ReadonlyArray<string> = RULE_IDS

/**
 * fallow's issue registry as acl/fallow's CHECK_KINDS spells it: every result key of a check finding (boundary
 * violations other than boundary_call_violations have their own mapping), with the rule's id and description.
 */
export const registryKinds = (): Readonly<Record<string, { readonly id: string; readonly description: string }>> =>
  Object.fromEntries(
    readRegistry().flatMap((entry) => {
      const key = entry.result_key
      return key === null || key === undefined || key.startsWith("boundary_") && key !== "boundary_call_violations"
        ? []
        : [[key, { id: entry.id, description: entry.description }]]
    })
  )

/** The ids in `ids` that have no entry in the shipped catalog. */
export const uncatalogued = (ids: ReadonlyArray<string>) =>
  load(docsDir).pipe(Effect.map((catalog) => ids.filter((id) => !catalog.entries.has(id))))

const idOf = (text: string): string | undefined => /^id:\s*(\S+)\s*$/mu.exec(text)?.[1]

/** The ids of the hand-written oxlint docs: every doc under docs/rules/oxlint except inherited/. */
export const handWrittenOxlintIds = Effect.gen(function*() {
  const files = yield* Files
  const paths = (yield* files.list(oxlintDocs)).filter((path) => path.endsWith(".md") && !path.startsWith("inherited/"))
  const ids = yield* Effect.forEach(paths, (path) => files.read(`${oxlintDocs}/${path}`).pipe(Effect.map(idOf)))
  return ids.filter((id) => id !== undefined)
})

/** Every rule doc under docs/rules, as path (relative to docs/rules) and text. */
const ruleDocs = Effect.gen(function*() {
  const files = yield* Files
  const paths = (yield* files.list(`${docsDir}/rules`)).filter((path) => path.endsWith(".md"))
  return yield* Effect.forEach(paths, (path) => files.read(`${docsDir}/rules/${path}`).pipe(Effect.map((text) => ({ path, text }))))
})

/**
 * The rule docs whose frontmatter names an upstream url that their body doesn't link. A finding's See: is the shipped
 * doc, so the doc is where a reader finds the upstream page.
 */
export const docsWithoutUpstreamLink = ruleDocs.pipe(
  Effect.map((docs) =>
    docs.flatMap(({ path, text }) => {
      const url = /^url:\s*(\S+)\s*$/mu.exec(text)?.[1]
      const body = text.replace(/^---\n[\s\S]*?\n---\n/u, "")
      return url === undefined || body.includes(url) ? [] : [path]
    })
  )
)

/** Words from the process that built this package, which mean nothing to a consumer reading its docs (R13). */
const WORKFLOW_TERMS = /\b(?:a|any|each|map|the|this) slices?\b|\bthe design\b|\bdesign decision\b|\bGate [12]\b|\bimplementer\b|\bdecision \d+\b/iu

/** Every doc the package ships under docs/ (rule docs, ADRs, guides) that uses a workflow term, as "path: line". */
export const docsWithWorkflowTerms = Effect.gen(function*() {
  const files = yield* Files
  const paths = (yield* files.list(docsDir)).filter((path) => path.endsWith(".md"))
  const texts = yield* Effect.forEach(paths, (path) => files.read(`${docsDir}/${path}`).pipe(Effect.map((text) => ({ path, text }))))
  return texts.flatMap(({ path, text }) =>
    text.split("\n").filter((line) => WORKFLOW_TERMS.test(line)).map((line) => `${path}: ${line.trim()}`)
  )
})

const versionParts = (version: string): ReadonlyArray<number> => version.split(".").map(Number)

/** Whether version a is later than b; both are MAJOR.MINOR.PATCH. */
const isLater = (a: string, b: string): boolean => {
  const [x, y] = [versionParts(a), versionParts(b)]
  const at = x.findIndex((part, index) => part !== y[index])
  return at !== -1 && (x[at] ?? 0) > (y[at] ?? 0)
}

/**
 * The "## <version>" heading of the package's own CHANGELOG.md, which ships with it, or undefined when the file or
 * the heading is missing.
 */
export const changelogHeading = (version: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    const text = yield* files.read(`${packageDir}CHANGELOG.md`)
    return text.split("\n").find((line) => line === `## ${version}` || line.startsWith(`## ${version} `))
  }).pipe(Effect.orElseSucceed(() => undefined))

/** This package's version, from its package.json. */
export const packageVersion = Effect.gen(function*() {
  const files = yield* Files
  const text = yield* files.read(`${packageDir}package.json`)
  return /"version":\s*"([^"]+)"/u.exec(text)?.[1] ?? ""
})

/**
 * The rule docs whose `since` is later than this package's version. The growth check lets a rule's count grow in the
 * change that upgrades past its since, so a since ahead of the release would let a pull request grow the baseline.
 */
export const docsSinceAfter = (version: string) =>
  ruleDocs.pipe(
    Effect.map((docs) =>
      docs.flatMap(({ path, text }) => {
        const since = /^since:\s*(\S+)\s*$/mu.exec(text)?.[1]
        return since !== undefined && isLater(since, version) ? [`${path} (since ${since})`] : []
      })
    )
  )

/** The docs a generator would write differently or newly, and the generated docs on disk it wouldn't write. */
interface Staleness {
  readonly changed: ReadonlyArray<string>
  readonly extra: ReadonlyArray<string>
}

/** A file's text, or undefined when it can't be read (a doc the generator would add). */
const readOrNone = (file: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    return yield* files.read(file)
  }).pipe(Effect.orElseSucceed(() => undefined))

/** The since of each inherited oxlint doc on disk, by id. */
const inheritedSince = Effect.gen(function*() {
  const files = yield* Files
  const paths = (yield* files.list(`${oxlintDocs}/inherited`)).filter((path) => path.endsWith(".md"))
  const texts = yield* Effect.forEach(paths, (path) => files.read(`${oxlintDocs}/inherited/${path}`))
  return new Map(texts.flatMap((text) => {
    const [id, since] = [idOf(text), /^since:\s*(\S+)\s*$/mu.exec(text)?.[1]]
    return id === undefined || since === undefined ? [] : [[id, since] as const]
  }))
})

/**
 * What src/acl/oxlint/gen-inherited.ts would change when run on the given print-config output; paths are under
 * docs/rules/oxlint. Like the generator, a doc on disk keeps its since and a new one gets the package's version.
 */
export const staleInheritedDocs = (printConfig: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    const config = yield* decodePrintConfig(printConfig)
    const [existing, version] = [yield* inheritedSince, yield* packageVersion]
    const generated = yield* inheritedDocs(
      enabledRules(config),
      new Set(yield* handWrittenOxlintIds),
      (id) => existing.get(id) ?? version
    )
    const onDisk = (yield* files.list(`${oxlintDocs}/inherited`)).filter((path) => path.endsWith(".md"))
    const written = new Set(generated.map((doc) => doc.path))
    const changed: Array<string> = []
    for (const doc of generated) {
      if ((yield* readOrNone(`${oxlintDocs}/${doc.path}`)) !== doc.content) {
        changed.push(doc.path)
      }
    }
    const staleness: Staleness = {
      changed,
      extra: onDisk.map((path) => `inherited/${path}`).filter((path) => !written.has(path)).sort()
    }
    return staleness
  })

/** The fallow docs that fallow/gen-docs.ts would write differently or newly; names are under docs/rules/fallow. */
export const staleFallowDocs = Effect.gen(function*() {
  const changed: Array<string> = []
  for (const [name, content] of generate(readRegistry(), sinceOnDisk())) {
    if ((yield* readOrNone(`${outputDir}${name}`)) !== content) {
      changed.push(name)
    }
  }
  return changed
})
