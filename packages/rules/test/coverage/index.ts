import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import { generate, outputDir, readRegistry } from "../../fallow/gen-docs.ts"
import { ruleSchemaFile } from "../../src/acl/effect-tsgo/index.ts"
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

const SeverityMap = Schema.Record(Schema.String, Schema.String)
const RuleDefaults = Schema.Struct({
  definitions: Schema.Struct({
    effectLanguageServicePluginDiagnosticSeverityDefinition: Schema.Struct({
      properties: Schema.Record(Schema.String, Schema.Struct({ default: Schema.String }))
    })
  })
})
const BaseTsconfig = Schema.Struct({
  compilerOptions: Schema.Struct({
    plugins: Schema.Array(Schema.Struct({ name: Schema.String, diagnosticSeverity: SeverityMap }))
  })
})

/**
 * Every effect:<rule> that tsconfig/base.json reports (at error or warning), from @effect/tsgo's defaults in its
 * schema.json and the base tsconfig's overrides.
 */
export const effectRuleIds = Effect.gen(function*() {
  const files = yield* Files
  const defaults = Schema.decodeUnknownSync(Schema.fromJsonString(RuleDefaults))(yield* files.read(ruleSchemaFile()))
  const base = Schema.decodeUnknownSync(Schema.fromJsonString(BaseTsconfig))(
    yield* files.read(`${packageDir}tsconfig/base.json`)
  )
  const plugin = base.compilerOptions.plugins.find((entry) => entry.name === "@effect/language-service")
  const severities = {
    ...Object.fromEntries(
      Object.entries(defaults.definitions.effectLanguageServicePluginDiagnosticSeverityDefinition.properties)
        .map(([rule, { default: severity }]) => [rule, severity])
    ),
    ...plugin?.diagnosticSeverity
  }
  return Object.entries(severities)
    .filter(([, severity]) => severity === "error" || severity === "warning")
    .map(([rule]) => `effect:${rule}`)
})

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

/**
 * What oxlint/gen-inherited.ts would change when run on the given print-config output; paths are under
 * docs/rules/oxlint.
 */
export const staleInheritedDocs = (printConfig: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    const config = yield* decodePrintConfig(printConfig)
    const generated = yield* inheritedDocs(enabledRules(config), new Set(yield* handWrittenOxlintIds))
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
  for (const [name, content] of generate(readRegistry())) {
    if ((yield* readOrNone(`${outputDir}${name}`)) !== content) {
      changed.push(name)
    }
  }
  return changed
})
