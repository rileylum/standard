import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Path } from "effect"
import { packageDir, realLayer } from "../support/index.ts"

/**
 * The template's agent guide, read unrendered from template/: every project path it names exists in the template,
 * it points at Effect's guide and at pnpm check, and CLAUDE.md only includes it.
 */

const template = Effect.gen(function*() {
  const path = yield* Path.Path
  return path.resolve(packageDir, "../../template")
})

const readTemplate = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(path.join(yield* template, file))
  }).pipe(Effect.orDie)

/** A path exists in the template as itself, or as the .jinja file that renders to it. */
const existsInTemplate = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const full = path.join(yield* template, file.replace(/\/$/, ""))
    return (yield* fs.exists(full)) || (yield* fs.exists(`${full}.jinja`))
  }).pipe(Effect.orDie)

layer(realLayer)("template/AGENTS.md", (it) => {
  it.effect("every backticked apps/ or protocol/ path exists under template/", () =>
    Effect.gen(function*() {
      const guide = yield* readTemplate("AGENTS.md")
      // A path with a <placeholder> names no real file, so it isn't checked.
      const paths = [...guide.matchAll(/`([^`]+)`/g)].flatMap(([, text = ""]) =>
        (text.startsWith("apps/") || text.startsWith("protocol/")) && !text.includes("<") ? [text] : []
      )
      expect(paths.length).toBeGreaterThan(0)
      const missing = []
      for (const file of paths) {
        if (!(yield* existsInTemplate(file))) {
          missing.push(file)
        }
      }
      expect(missing).toEqual([])
    }))

  it.effect("names node_modules/effect/AGENTS.md and pnpm check", () =>
    Effect.gen(function*() {
      const guide = yield* readTemplate("AGENTS.md")
      expect(guide).toContain("node_modules/effect/AGENTS.md")
      expect(guide).toContain("pnpm check")
    }))

  it.effect("template/CLAUDE.md is exactly @AGENTS.md", () =>
    Effect.gen(function*() {
      expect(yield* readTemplate("CLAUDE.md")).toBe("@AGENTS.md\n")
    }))
})
