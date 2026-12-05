import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { generate, readRegistry } from "../../fallow/index.ts"
import { CHECK_KINDS } from "../../src/acl/fallow/index.ts"
import { decode as decodeOxlint, INHERITED_FIX } from "../../src/acl/oxlint/index.ts"
import { printConfigRecording, recordings as oxlintRecordings } from "../../src/acl/oxlint/testing/index.ts"
import { load } from "../../src/catalog/index.ts"
import { Files, layer as platformLayer } from "../../src/platform/index.ts"
import { packageDir } from "../support/index.ts"
import {
  changelogHeading,
  docsSinceAfter,
  docsWithoutUpstreamLink,
  docsWithWorkflowTerms,
  effectRuleIds,
  packageVersion,
  fallowRuleIds,
  handWrittenOxlintIds,
  oxlintRuleIds,
  registryKinds,
  staleFallowDocs,
  staleInheritedDocs,
  uncatalogued
} from "./index.ts"

/** P7: every rule check can report has a catalog entry, and the generated entries are current. */

/** Each `--save-baseline --rule <id>` in the texts that isn't followed by --adr, as "path: command". */
const withoutAdr = (texts: ReadonlyArray<{ readonly path: string; readonly text: string }>): ReadonlyArray<string> =>
  texts.flatMap(({ path, text }) =>
    [...text.matchAll(/--save-baseline --rule (\S+)(\s+--adr)?/gu)].flatMap((match) =>
      match[2] === undefined ? [`${path}: ${match[0]}`] : []
    )
  )

describe("the shipped catalog: every doc", () => {
  it.effect("links its upstream url in its body, since a finding's See: is the shipped doc", () =>
    Effect.gen(function*() {
      expect(yield* docsWithoutUpstreamLink).toEqual([])
    }).pipe(Effect.provide(platformLayer)))

  it.effect("has a since no later than the package's version, so raising since can't open a baseline to growth", () =>
    Effect.gen(function*() {
      const version = yield* packageVersion
      expect(version).toMatch(/^\d+\.\d+\.\d+$/u)
      expect(yield* docsSinceAfter(version)).toEqual([])
    }).pipe(Effect.provide(platformLayer)))

  it.effect("says what to change in the project's terms, never in the terms of the workflow that built the package", () =>
    Effect.gen(function*() {
      expect(yield* docsWithWorkflowTerms).toEqual([])
    }).pipe(Effect.provide(platformLayer)))

  it.effect("the package ships its CHANGELOG.md, with an entry for its version", () =>
    Effect.gen(function*() {
      const version = yield* packageVersion
      expect(yield* changelogHeading(version)).toContain(`## ${version}`)
    }).pipe(Effect.provide(platformLayer)))

  it.effect("teaches --save-baseline --rule only with --adr", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const dir = `${packageDir}/docs/rules`
      const docs = (yield* files.list(dir)).filter((path) => path.endsWith(".md"))
      const texts = yield* Effect.forEach(docs, (path) => files.read(`${dir}/${path}`).pipe(Effect.map((text) => ({ path, text }))))
      expect(withoutAdr(texts)).toEqual([])
      expect(texts.filter(({ text }) => text.includes("--save-baseline --rule")).length).toBeGreaterThan(200)
    }).pipe(Effect.provide(platformLayer)))

  it("the --adr check catches a command that leaves it out", () => {
    expect(withoutAdr([{ path: "a.md", text: "run `check --save-baseline --rule oxlint:eslint/curly` once" }])).toEqual([
      "a.md: --save-baseline --rule oxlint:eslint/curly`"
    ])
    expect(withoutAdr([{ path: "b.md", text: "run `check --save-baseline --rule <id> --adr docs/adr/<name>.md`" }])).toEqual([])
  })

  it.effect("the since check catches a doc ahead of the version", () =>
    Effect.gen(function*() {
      expect((yield* docsSinceAfter("0.0.9")).length).toBeGreaterThan(0)
      expect(yield* docsSinceAfter("0.3.0")).toEqual([])
      expect(yield* docsSinceAfter("1.0.0")).toEqual([])
    }).pipe(Effect.provide(platformLayer)))
})

describe("the shipped catalog: tsgo and Effect", () => {
  it.effect("has an entry for ts:type-error and every Effect rule tsconfig/base.json reports", () =>
    Effect.gen(function*() {
      const reported = yield* effectRuleIds
      expect(yield* uncatalogued(["ts:type-error", ...reported])).toEqual([])
      expect(reported).toContain("effect:floatingEffect")
    }).pipe(Effect.provide(platformLayer)))
})

describe("the shipped catalog: oxlint", () => {
  it.effect("every rule the preset enables has an entry, and every hand-written entry is an enabled rule", () =>
    Effect.gen(function*() {
      const enabled = yield* oxlintRuleIds(printConfigRecording.stdout)
      expect(yield* uncatalogued(enabled)).toEqual([])
      expect((yield* handWrittenOxlintIds).filter((id) => id !== "oxlint:parse-error" && !enabled.includes(id))).toEqual([])
      expect(enabled).toContain("oxlint:eslint/max-lines")
      expect(enabled).toContain("oxlint:standard/no-root-reexport")
      expect(enabled).not.toContain("oxlint:quality/no-object-parameters")
    }).pipe(Effect.provide(platformLayer)))

  it.effect("every finding in the recordings is catalogued", () =>
    Effect.gen(function*() {
      const catalog = yield* load(`${packageDir}/docs`)
      for (const recording of Object.values(oxlintRecordings)) {
        yield* catalog.enrich(yield* decodeOxlint(recording, "/fixture"))
      }
    }).pipe(Effect.provide(platformLayer)))

  it.effect("re-running the generator on the recorded print-config changes no file", () =>
    Effect.gen(function*() {
      expect(yield* staleInheritedDocs(printConfigRecording.stdout)).toEqual({ changed: [], extra: [] })
      const catalog = yield* load(`${packageDir}/docs`)
      expect(catalog.entries.get("oxlint:eslint/curly")?.fix).toBe(INHERITED_FIX)
    }).pipe(Effect.provide(platformLayer)))
})

describe("the shipped catalog: fallow", () => {
  it.effect("every rule the engine can report has a catalog entry", () =>
    Effect.gen(function*() {
      expect(yield* uncatalogued(fallowRuleIds)).toEqual([])
    }).pipe(Effect.provide(platformLayer)))

  it("CHECK_KINDS is fallow's issue registry: every result key, its id and its description", () => {
    expect(CHECK_KINDS).toEqual(registryKinds())
  })

  it.effect("re-running fallow/gen-docs.ts changes no file", () =>
    Effect.gen(function*() {
      expect(yield* staleFallowDocs).toEqual([])
    }).pipe(Effect.provide(platformLayer)))

  it("gen-docs keeps a doc's since, and stamps a rule new to the registry with the release's version", () => {
    // Upgrading 0.1.0 → 0.2.0: every doc but unused-type was on disk in 0.1.0.
    const docs = generate(readRegistry(), (name) => (name === "unused-type.md" ? "0.2.0" : "0.1.0"))
    const since = (name: string) => /^since: (\S+)$/mu.exec(docs.get(name) ?? "")?.[1]
    expect([since("unused-type.md"), since("unused-file.md"), since("circular-dependency.md")]).toEqual([
      "0.2.0",
      undefined,
      "0.1.0"
    ])
  })
})
