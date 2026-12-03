import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Finding } from "../findings/index.ts"
import { filesLayer } from "../platform/testing/index.ts"
import { load } from "./index.ts"

const doc = (fields: Record<string, string>) =>
  `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join("\n")}\n---\n\n# Rule\n`

const docs = {
  "/docs/rules/effect/floatingEffect.md": doc({
    id: "effect:floatingEffect",
    fix: "Yield it with yield*, or assign it.",
    adr: "effect-stack",
    since: "0.1.0"
  }),
  "/docs/rules/oxlint/inherited/eslint/no-debugger.md": doc({
    id: "oxlint:eslint/no-debugger",
    fix: '"Follow the rule\'s documentation"',
    adr: "effect-stack",
    since: "0.2.0",
    url: "https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-debugger.html"
  }),
  "/docs/rules/README.txt": "not a rule",
  "/docs/adr/effect-stack.md": "# ADR\n"
}

const floating: Finding = {
  engine: "effect",
  rule: "floatingEffect",
  file: "src/billing/a.ts",
  line: 2,
  col: 1,
  severity: "error",
  message: "This Effect value is neither yielded nor used in an assignment."
}

describe("catalog", () => {
  it.effect("enrich fills fix, doc and adr from the rule's doc", () =>
    Effect.gen(function*() {
      const catalog = yield* load("/docs", { displayDir: "node_modules/@standard/rules/docs" })
      expect(yield* catalog.enrich([floating])).toEqual([{
        ...floating,
        fix: "Yield it with yield*, or assign it.",
        doc: "node_modules/@standard/rules/docs/rules/effect/floatingEffect.md",
        adr: "node_modules/@standard/rules/docs/adr/effect-stack.md"
      }])
    }).pipe(Effect.provide(filesLayer(docs))))

  it.effect("the doc is the shipped file even when the entry has an upstream url, and quotes are stripped", () =>
    Effect.gen(function*() {
      const catalog = yield* load("/docs")
      const [found] = yield* catalog.enrich([{ ...floating, engine: "oxlint", rule: "eslint/no-debugger" }])
      expect(found?.doc).toBe("/docs/rules/oxlint/inherited/eslint/no-debugger.md")
      expect(found?.fix).toBe("Follow the rule's documentation")
      expect(found?.adr).toBe("/docs/adr/effect-stack.md")
    }).pipe(Effect.provide(filesLayer(docs))))

  it.effect("keeps a fix the finding already carries", () =>
    Effect.gen(function*() {
      const catalog = yield* load("/docs")
      const [found] = yield* catalog.enrich([{ ...floating, fix: "Remove billing from standard.json." }])
      expect(found?.fix).toBe("Remove billing from standard.json.")
    }).pipe(Effect.provide(filesLayer(docs))))

  it.effect("an unknown id gives MissingCatalogEntry", () =>
    Effect.gen(function*() {
      const catalog = yield* load("/docs")
      const error = yield* Effect.flip(catalog.enrich([floating, { ...floating, rule: "noSuchRule" }]))
      expect(error._tag).toBe("MissingCatalogEntry")
      expect(error.rule).toBe("effect:noSuchRule")
    }).pipe(Effect.provide(filesLayer(docs))))

  it.effect("since gives the version from the rule's doc", () =>
    Effect.gen(function*() {
      const catalog = yield* load("/docs")
      expect(yield* catalog.since("oxlint:eslint/no-debugger")).toBe("0.2.0")
      expect((yield* Effect.flip(catalog.since("ts:nope")))._tag).toBe("MissingCatalogEntry")
    }).pipe(Effect.provide(filesLayer(docs))))

  it.effect("a duplicate id fails", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(load("/docs"))
      expect(error._tag).toBe("CatalogInvalid")
      expect(error.message).toContain("duplicate id effect:floatingEffect")
    }).pipe(Effect.provide(filesLayer({
      ...docs,
      "/docs/rules/effect/copy.md": docs["/docs/rules/effect/floatingEffect.md"]
    }))))

  it.effect("an ADR with no file fails", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(load("/docs"))
      expect(error._tag).toBe("CatalogInvalid")
      expect(error.message).toContain("ADR missing-topic")
    }).pipe(Effect.provide(filesLayer({
      "/docs/rules/ts/type-error.md": doc({ id: "ts:type-error", fix: "Fix it.", adr: "missing-topic", since: "0.1.0" })
    }))))

  it.effect("a doc without frontmatter, or with a bad since, fails", () =>
    Effect.gen(function*() {
      const none = yield* Effect.flip(load("/docs").pipe(Effect.provide(filesLayer({
        "/docs/rules/ts/type-error.md": "# no frontmatter\n"
      }))))
      expect(none._tag).toBe("CatalogInvalid")
      const badSince = yield* Effect.flip(load("/docs").pipe(Effect.provide(filesLayer({
        ...docs,
        "/docs/rules/ts/type-error.md": doc({ id: "ts:type-error", fix: "Fix it.", adr: "effect-stack", since: "1.0" })
      }))))
      expect(badSince._tag).toBe("CatalogInvalid")
    }))
})
