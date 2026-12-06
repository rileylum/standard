import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Schema } from "effect"
import { Process } from "../../platform/index.ts"
import { copyFixture, realLayer, RECORDED_ROOT, recording, saveRecording } from "../../../test/support/index.ts"
import { decode, decodePrintConfig, enabledRules, lintArgs, make, printConfigArgs, resolveCommand } from "./index.ts"
import type { RecordedFixture } from "./testing/index.ts"
import { printConfigFile, printConfigRecording, recordingFile, recordings } from "./testing/index.ts"

const Recording = Schema.fromJsonString(Schema.Struct({
  fixture: Schema.String,
  code: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String
}))

const runOxlint = (args: ReadonlyArray<string>, root: string) =>
  Effect.gen(function*() {
    const process = yield* Process
    const command = resolveCommand()
    return yield* process.run(command.cmd, [...command.prefix, ...args], root)
  })

describe("real oxlint on fixture copies", () => {
  const fixtures = Object.keys(recordings).filter((fixture): fixture is RecordedFixture => fixture in recordings)
  for (const fixture of fixtures) {
    it.effect(`${fixture} gives the recorded findings`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture(fixture)
        if (recording) {
          yield* saveRecording(recordingFile(fixture), fixture, yield* runOxlint(lintArgs(), root), root)
        }
        const fs = yield* FileSystem.FileSystem
        const recorded = yield* Schema.decodeUnknownEffect(Recording)(yield* fs.readFileString(recordingFile(fixture)))
        const engine = yield* make
        expect(yield* engine.run({ root })).toEqual(yield* decode(recorded, RECORDED_ROOT))
      }).pipe(Effect.provide(realLayer)))
  }

  it.effect("clean gives no findings, though its platform/ module calls console.log and reads process.env", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const fs = yield* FileSystem.FileSystem
      const platform = yield* fs.readFileString(`${root}/src/platform/index.ts`)
      expect(platform).toContain("console.log")
      expect(platform).toContain("process.env")
      const engine = yield* make
      expect(yield* engine.run({ root })).toEqual([])
    }).pipe(Effect.provide(realLayer)))

  it.effect("narrowed to one file, lints only that file", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/oxlint-eslint-no-console")
      const engine = yield* make
      const findings = yield* engine.run({ root, files: ["src/billing/index.ts"] })
      expect(findings.map((finding) => [finding.rule, finding.file])).toEqual([["eslint/no-console", "src/billing/index.ts"]])
      expect(yield* engine.run({ root, files: ["src/platform/index.ts", "README.md"] })).toEqual([])
    }).pipe(Effect.provide(realLayer)))

  it.effect(String.raw`worktree folders named with glob syntax (\, !, *) are left out, and the project's own files still linted`, () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/oxlint-eslint-no-console")
      const fs = yield* FileSystem.FileSystem
      const source = yield* fs.readFileString(`${root}/src/billing/index.ts`)
      const worktrees = [String.raw`s\r\c`, String.raw`\wt`, "!wt", "a*b"]
      for (const folder of worktrees) {
        yield* fs.makeDirectory(`${root}/${folder}/src/billing`, { recursive: true })
        yield* fs.writeFileString(`${root}/${folder}/src/billing/index.ts`, source)
      }
      const engine = yield* make
      const findings = yield* engine.run({ root, worktrees })
      expect(findings.map((finding) => [finding.rule, finding.file])).toEqual([["eslint/no-console", "src/billing/index.ts"]])
    }).pipe(Effect.provide(realLayer)))

  it.effect("--print-config gives the recorded rules", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const result = yield* runOxlint(printConfigArgs, root)
      expect(result.code).toBe(0)
      const config = yield* decodePrintConfig(result.stdout)
      // Only the rules are kept: the rest of print-config names this machine's paths.
      const kept = { rules: config.rules, overrides: (config.overrides ?? []).map((override) => ({ rules: override.rules ?? {} })) }
      if (recording) {
        const fs = yield* FileSystem.FileSystem
        const stored = { fixture: "print-config", code: result.code, stdout: JSON.stringify(kept, null, 2), stderr: "" }
        yield* fs.writeFileString(printConfigFile, `${JSON.stringify(stored, null, 2)}\n`)
      }
      const recorded = yield* decodePrintConfig(printConfigRecording.stdout)
      expect(enabledRules(config)).toEqual(enabledRules(recorded))
    }).pipe(Effect.provide(realLayer)))
})
