import { Effect, Schema } from "effect"
import { ruleId } from "../findings/index.ts"
import type { Finding } from "../findings/index.ts"
import { Files } from "../platform/index.ts"
import type { FileError } from "../platform/index.ts"

const Version = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/))

/** A rule doc's frontmatter. */
const Frontmatter = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z-]*:\S+$/)),
  fix: Schema.NonEmptyString,
  adr: Schema.String.check(Schema.isPattern(/^[a-z0-9-]+$/)),
  since: Version,
  url: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^https:\/\//)))
})
const decodeFrontmatter = Schema.decodeUnknownEffect(Frontmatter)

interface CatalogEntry {
  readonly id: string
  readonly fix: string
  readonly since: string
  /**
   * What a finding's doc becomes: the doc file's path, so the advice is readable offline. A doc with an upstream url
   * links it in its body.
   */
  readonly doc: string
  /** The ADR file's path. */
  readonly adr: string
}

export class MissingCatalogEntry extends Schema.TaggedError<MissingCatalogEntry>()("MissingCatalogEntry", {
  rule: Schema.String
}) {}

export class CatalogInvalid extends Schema.TaggedError<CatalogInvalid>()("CatalogInvalid", {
  file: Schema.String,
  message: Schema.String
}) {}

export interface Catalog {
  readonly entries: ReadonlyMap<string, CatalogEntry>
  /** Adds fix, doc and adr to each finding. A fix the finding already carries is kept: it is the more specific. */
  readonly enrich: (findings: ReadonlyArray<Finding>) => Effect.Effect<ReadonlyArray<Finding>, MissingCatalogEntry>
  /** The package version that added the rule or last made it stricter. */
  readonly since: (rule: string) => Effect.Effect<string, MissingCatalogEntry>
}

const parseFrontmatter = (text: string): Record<string, string> | undefined => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (match === null) {
    return undefined
  }
  const fields: Record<string, string> = {}
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const field = /^([A-Za-z]+):\s*(.*)$/.exec(line)
    if (field === null) {
      continue
    }
    const raw = (field[2] ?? "").trim()
    fields[field[1] ?? ""] = /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw
  }
  return fields
}

const join = (dir: string, path: string) => `${dir.replace(/\/+$/, "")}/${path}`

interface LoadOptions {
  /** How doc and ADR paths are shown, e.g. node_modules/@standard/rules/docs. Defaults to docsDir. */
  readonly displayDir?: string
}

/**
 * Reads every rule doc under `<docsDir>/rules`, keyed by its frontmatter id.
 * A doc without valid frontmatter, a duplicate id or an ADR with no file under `<docsDir>/adr` fails.
 */
export const load = Effect.fnUntraced(function*(
  docsDir: string,
  options: LoadOptions = {}
): Effect.fn.Return<Catalog, CatalogInvalid | FileError, Files> {
  const files = yield* Files
  const displayDir = options.displayDir ?? docsDir
  const docs = (yield* files.list(join(docsDir, "rules"))).filter((path) => path.endsWith(".md"))
  const entries = new Map<string, CatalogEntry>()

  for (const doc of docs) {
    const file = join(join(docsDir, "rules"), doc)
    const fields = parseFrontmatter(yield* files.read(file))
    if (fields === undefined) {
      return yield* new CatalogInvalid({ file, message: "no frontmatter" })
    }
    const meta = yield* decodeFrontmatter(fields).pipe(
      Effect.mapError((error) => new CatalogInvalid({ file, message: error.message }))
    )
    if (entries.has(meta.id)) {
      return yield* new CatalogInvalid({ file, message: `duplicate id ${meta.id}` })
    }
    const adrFile = `adr/${meta.adr}.md`
    if (!(yield* files.exists(join(docsDir, adrFile)))) {
      return yield* new CatalogInvalid({ file, message: `ADR ${meta.adr} has no file ${adrFile}` })
    }
    entries.set(meta.id, {
      id: meta.id,
      fix: meta.fix,
      since: meta.since,
      doc: join(displayDir, `rules/${doc}`),
      adr: join(displayDir, adrFile)
    })
  }

  const entry = (rule: string): Effect.Effect<CatalogEntry, MissingCatalogEntry> => {
    const found = entries.get(rule)
    return found === undefined ? Effect.fail(new MissingCatalogEntry({ rule })) : Effect.succeed(found)
  }

  return {
    entries,
    enrich: (findings) =>
      Effect.forEach(findings, (finding) =>
        entry(ruleId(finding)).pipe(
          Effect.map((found): Finding => ({ ...finding, fix: finding.fix ?? found.fix, doc: found.doc, adr: found.adr }))
        )),
    since: (rule) => entry(rule).pipe(Effect.map((found) => found.since))
  }
})
