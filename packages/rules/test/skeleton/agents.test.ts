import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Path, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { git, packageDir, realLayer } from "../support/index.ts"

/**
 * The template's agent guide, read unrendered from template/: every project path it names exists in the template,
 * it points at Effect's guide and at pnpm check, and CLAUDE.md only includes it. Also the guard's two hook files:
 * each parses as JSON, every command fails closed, and each Stop command, run with sh where the guard can't load,
 * writes the stuck file as the guard does.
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

  it.effect("names CODEX_SANDBOX_NETWORK_DISABLED, the variable a socket test skips on", () =>
    Effect.gen(function*() {
      expect(yield* readTemplate("AGENTS.md")).toContain("CODEX_SANDBOX_NETWORK_DISABLED")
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
      // pnpm's config, ignore files at any depth and .github/ are config; snapshots and test folders are tests.
      expect(protectedList(readme)).toEqual(
        expect.arrayContaining([".npmrc", ".pnpmfile.cjs", ".gitignore", ".ignore", ".github/", "__snapshots__/", "test/"])
      )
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
        }
        expect(others.length).toBeGreaterThan(0)
        expect(others.filter((command) => command.includes("stop_hook_active"))).toEqual([])
      }))
  }
})

const collect = (stream: Stream.Stream<Uint8Array, unknown>) => stream.pipe(Stream.decodeText(), Stream.mkString)

/**
 * A file's Stop command run as the harness runs it (sh -c in the folder, a continuing stop's payload on stdin) where
 * the guard can't load: the folder has no node_modules. CLAUDE_PROJECT_DIR is the folder, and STANDARD_STUCK as given.
 */
const unavailableStop = (file: string, folder: string, stuck: string) =>
  Effect.gen(function*() {
    const [command = ""] = commandsOf(yield* readTemplate(file), (event) => event === "Stop")
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const payload = JSON.stringify({ session_id: "s", cwd: folder, hook_event_name: "Stop", stop_hook_active: true })
    const handle = yield* spawner.spawn(ChildProcess.make("sh", ["-c", command], {
      cwd: folder,
      env: { CLAUDE_PROJECT_DIR: folder, STANDARD_STUCK: stuck },
      extendEnv: true,
      stdin: Stream.make(new TextEncoder().encode(payload))
    }))
    const [stdout, , code] = yield* Effect.all([collect(handle.stdout), collect(handle.stderr), handle.exitCode], { concurrency: "unbounded" })
    expect(Number(code)).toBe(0)
    const message: { systemMessage: string } = JSON.parse(stdout)
    return message.systemMessage
  }).pipe(Effect.scoped, Effect.orDie)

/** A new folder for the project, by its real path (git's for Codex), and one outside it; Codex's is a git repository. */
const folders = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const project = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "standard-stop-" }))
    if (file.startsWith(".codex")) {
      yield* git(project, ["init", "-q"])
    }
    return { fs, project, outside: yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "standard-outside-" })) }
  }).pipe(Effect.orDie)

layer(realLayer)("the template's Stop commands write the stuck file as the guard does", (it) => {
  for (const file of [".claude/settings.json", ".codex/hooks.json"]) {
    it.effect(`${file}: a new stuck file starts with its title, and the message names it`, () =>
      Effect.gen(function*() {
        const { fs, project } = yield* folders(file)
        expect(yield* unavailableStop(file, project, "")).toContain(`(see ${project}/stuck.md)`)
        expect(yield* fs.readFileString(`${project}/stuck.md`)).toMatch(/^# Stuck: a stop the guard couldn't check\n\nguard unavailable \(exit \d+\)\n/u)
      }).pipe(Effect.scoped, Effect.orDie))

    it.effect(`${file}: a STANDARD_STUCK of only whitespace counts as unset`, () =>
      Effect.gen(function*() {
        const { fs, project } = yield* folders(file)
        expect(yield* unavailableStop(file, project, " \t")).toContain(`(see ${project}/stuck.md)`)
        expect((yield* fs.readDirectory(project)).filter((name) => name !== ".git")).toEqual(["stuck.md"])
      }).pipe(Effect.scoped, Effect.orDie))

    it.effect(`${file}: a link at the stuck file or as its folder isn't followed, and the message says it couldn't be written`, () =>
      Effect.gen(function*() {
        const { fs, outside, project } = yield* folders(file)
        yield* fs.symlink(`${outside}/target.md`, `${project}/stuck.md`)
        expect(yield* unavailableStop(file, project, "")).toContain(`the stuck file ${project}/stuck.md couldn't be written`)
        yield* fs.symlink(outside, `${project}/linked`)
        expect(yield* unavailableStop(file, project, "linked/s.md")).toContain("couldn't be written")
        expect(yield* fs.readDirectory(outside)).toEqual([])
      }).pipe(Effect.scoped, Effect.orDie))

    it.effect(`${file}: a path with " and \\ still gives one line of JSON that names it`, () =>
      Effect.gen(function*() {
        const { fs, project } = yield* folders(file)
        expect(yield* unavailableStop(file, project, String.raw`a"b\c.md`)).toContain(String.raw`(see ${project}/a"b\c.md)`)
        expect(yield* fs.exists(String.raw`${project}/a"b\c.md`)).toBe(true)
      }).pipe(Effect.scoped, Effect.orDie))
  }
})
