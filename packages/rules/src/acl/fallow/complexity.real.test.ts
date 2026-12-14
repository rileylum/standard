import { afterEach, describe, expect, it, vi } from "@effect/vitest"
import { Effect, FileSystem, Schema } from "effect"
import { withOxlint } from "../../findings/index.ts"
import { decode as decodeMap, renderConfig, toFallowConfig } from "../../map/index.ts"
import { Files, Process } from "../../platform/index.ts"
import { copyFixture, realLayer, recording, saveRecording } from "../../../test/support/index.ts"
import { complexityCommand, CONFIG_FILE, decodeComplexity, functionComplexity } from "./index.ts"
import { complexityRecordings, recordingFile } from "./testing/index.ts"

const Recording = Schema.fromJsonString(Schema.Struct({
  fixture: Schema.String,
  code: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String
}))

afterEach(() => {
  vi.unstubAllEnvs()
})

/** fallow's part of the reading, with no number from oxlint. */
const withoutOxlint = functionComplexity(() => Effect.succeed([]))

describe("real fallow health on fixture copies", () => {
  for (const fixture of Object.keys(complexityRecordings)) {
    it.effect(`${fixture} gives the recorded functions`, () =>
      Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const files = yield* Files
        const root = yield* copyFixture(fixture)
        const map = yield* decodeMap(yield* files.read(`${root}/standard.json`))
        const file = recordingFile(fixture, "complexity")
        if (recording) {
          const process = yield* Process
          yield* files.write(`${root}/${CONFIG_FILE}`, renderConfig(toFallowConfig(map)))
          const result = yield* process.runBin(complexityCommand.bin, complexityCommand.args, root)
          yield* saveRecording(file, fixture, result, root)
        }
        const recorded = yield* Schema.decodeUnknownEffect(Recording)(yield* fs.readFileString(file))
        const { functions } = yield* withoutOxlint(map, root)
        expect(functions).toEqual(withOxlint(yield* decodeComplexity(recorded), []).functions)
      }).pipe(Effect.provide(realLayer)))
  }

  it.effect("test functions are listed even when the environment turns fallow's production mode on", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const root = yield* copyFixture("violations/fallow-high-cognitive-complexity")
      const map = yield* decodeMap(yield* files.read(`${root}/standard.json`))
      yield* files.write(`${root}/src/billing/score.test.ts`, "export const inTest = (n: number): number => (n > 1 ? n : 1)\n")
      vi.stubEnv("FALLOW_PRODUCTION_HEALTH", "true")
      const { functions } = yield* withoutOxlint(map, root)
      expect(functions.map(({ file, name }) => `${file} ${name}`)).toContain("src/billing/score.test.ts inTest")
    }).pipe(Effect.provide(realLayer)))
})
