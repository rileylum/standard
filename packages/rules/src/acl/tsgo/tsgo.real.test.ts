import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Schema } from "effect"
import { Process } from "../../platform/index.ts"
import { copyFixture, realLayer, RECORDED_ROOT, recording, saveRecording } from "../../../test/support/index.ts"
import { command, decode, make } from "./index.ts"
import { recordingFile, recordings } from "./testing/index.ts"

const Recording = Schema.fromJsonString(Schema.Struct({
  fixture: Schema.String,
  code: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String
}))

describe("real tool on fixture copies", () => {
  for (const fixture of Object.keys(recordings)) {
    it.effect(`${fixture} gives the recorded findings`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture(fixture)
        if (recording) {
          const process = yield* Process
          const { args, bin } = command(`${root}/.standard/tsc.tsbuildinfo`)
          const result = yield* process.runBin(bin, args, root)
          yield* saveRecording(recordingFile(fixture), fixture, result, root)
        }
        const fs = yield* FileSystem.FileSystem
        const recorded = yield* Schema.decodeUnknownEffect(Recording)(yield* fs.readFileString(recordingFile(fixture)))
        const engine = yield* make
        expect(yield* engine.run({ root })).toEqual(yield* decode(recorded, RECORDED_ROOT))
      }).pipe(Effect.provide(realLayer)))
  }
})
