import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Path } from "effect"
import { packageDir, realLayer } from "../support/index.ts"

/**
 * The template's agent guide, read unrendered from template/: every project path it names exists in the template,
 * it points at Effect's guide and at pnpm check, and CLAUDE.md only includes it. Also the guard's two hook files:
 * each parses as JSON, and every command fails closed.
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

/** What the guard's stop message tells the agent about a change the person made, as the guides repeat it. */
const PERSON_MADE_IT = "if the person made this change, leave it and tell them; protected changes belong between sessions or through the prompt"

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

  it.effect("names the guard's STANDARD_OWNS, Codex's /hooks and --save-baseline --rule", () =>
    Effect.gen(function*() {
      const guide = yield* readTemplate("AGENTS.md")
      expect(guide).toContain("STANDARD_OWNS")
      expect(guide).toContain("/hooks")
      expect(guide).toContain("--save-baseline --rule")
    }))

  it.effect("Guards defines its words, names the four hook points, and spells the baseline command one way", () =>
    Effect.gen(function*() {
      const guide = yield* readTemplate("AGENTS.md")
      for (const term of ["An ADR (architecture decision record)", "The map is `standard.json`", "Narrowing the map", "The Owns file is"]) {
        expect(guide).toContain(term)
      }
      const flat = guide.replaceAll("\n", " ")
      for (const point of ["when a session starts", "before each file edit", "after each edit", "when the agent stops"]) {
        expect(flat).toContain(point)
      }
      expect(guide).toContain("pnpm exec check --save-baseline --rule")
      expect(guide).not.toContain("pnpm check --save-baseline")
      expect(guide).not.toContain("never by a session")
    }))

  it.effect("tells the agent to leave a person's own protected change, beside the baseline save and beside copier update", () =>
    Effect.gen(function*() {
      const flat = (yield* readTemplate("AGENTS.md")).replaceAll(/\s+/gu, " ").toLowerCase()
      const guards = flat.slice(flat.indexOf("## guards"), flat.indexOf("## the rules"))
      const updates = flat.slice(flat.indexOf("## updates"))
      for (const section of [guards, updates]) {
        expect(section).toContain(PERSON_MADE_IT)
      }
      expect(guards).toContain("--save-baseline --rule")
      expect(updates).toContain("copier update")
    }))

  it.effect("never tells a person to set STANDARD_OWNS: Claude Code asks, and in Codex they make the change themselves or in Claude Code", () =>
    Effect.gen(function*() {
      const flat = (yield* readTemplate("AGENTS.md")).replaceAll("\n", " ")
      expect(flat).not.toMatch(/set `?STANDARD_OWNS/u)
      expect(flat).toContain("Codex can't ask, so it refuses: make the change yourself, or make it in Claude Code")
    }))
})

/** The backticked words of a guide's Guards "What's protected" list: up to the next blank line. */
const protectedList = (text: string): ReadonlyArray<string> => {
  const from = text.indexOf("What's protected:\n\n")
  const to = text.indexOf("\n\n", from + "What's protected:\n\n".length)
  expect(from).toBeGreaterThan(-1)
  return [...text.slice(from, to).matchAll(/`([^`]+)`/g)].map(([, word = ""]) => word)
}

layer(realLayer)("README.md and template/AGENTS.md Guards", (it) => {
  it.effect("protect the same paths, and spell the baseline command the same way", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const readme = yield* fs.readFileString(path.resolve(packageDir, "../../README.md")).pipe(Effect.orDie)
      const guide = yield* readTemplate("AGENTS.md")
      expect(protectedList(readme).length).toBeGreaterThan(10)
      expect(protectedList(guide)).toEqual(protectedList(readme))
      // pnpm's config and ignore files at any depth are config; snapshots and test folders are tests.
      expect(protectedList(readme)).toEqual(expect.arrayContaining([".npmrc", ".pnpmfile.cjs", ".gitignore", ".ignore", "__snapshots__/", "test/"]))
      expect(readme.replaceAll(/\s+/gu, " ").toLowerCase()).toContain(PERSON_MADE_IT)
      expect(readme).toContain("pnpm exec check --save-baseline")
      expect(readme).not.toContain("pnpm check --save-baseline")
    }))

  it.effect("README, AGENTS.md and the guards ADR never tell a person to set STANDARD_OWNS, which is a driver's", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const docs = [
        yield* fs.readFileString(path.resolve(packageDir, "../../README.md")).pipe(Effect.orDie),
        yield* fs.readFileString(path.resolve(packageDir, "docs/adr/guards.md")).pipe(Effect.orDie),
        yield* readTemplate("AGENTS.md")
      ]
      for (const doc of docs) {
        const flat = doc.replaceAll(/\s+/gu, " ")
        expect(flat).not.toMatch(/\bor sets? `?STANDARD_OWNS/u)
        expect(flat).toContain("in Claude Code")
      }
    }))
})

/** Every command string in a hook file, hooks.<Event>[].hooks[].command, for the events `which` keeps. */
const commandsOf = (text: string, which: (event: string) => boolean = () => true): ReadonlyArray<string> => {
  const parsed: { hooks: Record<string, ReadonlyArray<{ hooks: ReadonlyArray<{ command: string }> }>> } = JSON.parse(text)
  return Object.entries(parsed.hooks)
    .filter(([event]) => which(event))
    .flatMap(([, groups]) => groups.flatMap((group) => group.hooks.map((hook) => hook.command)))
}

layer(realLayer)("the template's guard hooks", (it) => {
  for (const file of [".claude/settings.json", ".codex/hooks.json"]) {
    it.effect(`${file} parses as JSON, and every command says "guard unavailable" when the guard can't run`, () =>
      Effect.gen(function*() {
        const commands = commandsOf(yield* readTemplate(file))
        expect(commands.length).toBeGreaterThan(0)
        expect(commands.filter((command) => !command.includes("guard unavailable"))).toEqual([])
      }))
    it.effect(`${file}: only the Stop command reads stop_hook_active, to let a stop it can't check through with a systemMessage`, () =>
      Effect.gen(function*() {
        const text = yield* readTemplate(file)
        const stop = commandsOf(text, (event) => event === "Stop")
        const others = commandsOf(text, (event) => event !== "Stop")
        expect(stop.length).toBe(1)
        for (const command of stop) {
          expect(command).toContain("stop_hook_active")
          expect(command).toContain("systemMessage")
          // The stop it lets through is written to the stuck file, where STANDARD_STUCK says or stuck.md.
          expect(command).toContain("${STANDARD_STUCK:-stuck.md}")
          expect(command).toContain("# Stuck: %s")
        }
        expect(others.length).toBeGreaterThan(0)
        expect(others.filter((command) => command.includes("stop_hook_active"))).toEqual([])
      }))
  }
})
