import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Schema } from "effect"
import { decode as decodeMap, renderConfig, toEdgesConfig, toFallowConfig } from "../../map/index.ts"
import { Files, Process } from "../../platform/index.ts"
import { copyFixture, realLayer, recording, saveRecording } from "../../../test/support/index.ts"
import { command, CONFIG_FILE, decode, decodeEdges, EDGES_CONFIG_FILE, edgesCommand, make, usedEdges } from "./index.ts"
import {
  edgesRecordings,
  type RecordedEdgesFixture,
  type RecordedFixture,
  recordingFile,
  recordings
} from "./testing/index.ts"

const Recording = Schema.fromJsonString(Schema.Struct({
  fixture: Schema.String,
  code: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String
}))

const readRecording = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return yield* Schema.decodeUnknownEffect(Recording)(yield* fs.readFileString(file))
  })

const mapAt = (root: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    return yield* decodeMap(yield* files.read(`${root}/standard.json`))
  })

describe("real fallow on fixture copies", () => {
  for (const fixture of Object.keys(recordings) as Array<RecordedFixture>) {
    it.effect(`${fixture} gives the recorded findings`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture(fixture)
        const map = yield* mapAt(root)
        if (recording) {
          const files = yield* Files
          const process = yield* Process
          yield* files.write(`${root}/${CONFIG_FILE}`, renderConfig(toFallowConfig(map)))
          const result = yield* process.runBin(command().bin, command().args, root)
          yield* saveRecording(recordingFile(fixture), fixture, result, root)
        }
        const recorded = yield* readRecording(recordingFile(fixture))
        const engine = yield* make(map)
        expect(yield* engine.run({ root })).toEqual(yield* decode(recorded))
      }).pipe(Effect.provide(realLayer)))
  }

  for (const fixture of Object.keys(edgesRecordings) as Array<RecordedEdgesFixture>) {
    it.effect(`${fixture} gives the recorded edges`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture(fixture)
        const map = yield* mapAt(root)
        if (recording) {
          const files = yield* Files
          const process = yield* Process
          yield* files.write(`${root}/${EDGES_CONFIG_FILE}`, renderConfig(toEdgesConfig(map)))
          const result = yield* process.runBin(edgesCommand.bin, edgesCommand.args, root)
          yield* saveRecording(recordingFile(fixture, "edges"), fixture, result, root)
        }
        const recorded = yield* readRecording(recordingFile(fixture, "edges"))
        expect(yield* usedEdges(map, root)).toEqual(yield* decodeEdges(recorded))
      }).pipe(Effect.provide(realLayer)))
  }

  it.effect("--changed-since reports a violation in a new file and leaves out an old one", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("violations/map-forbidden-import")
      const map = yield* mapAt(root)
      const process = yield* Process
      const head = (yield* process.run("git", ["rev-parse", "HEAD"], root)).stdout.trim()
      const files = yield* Files
      yield* files.write(
        `${root}/src/platform/extra.ts`,
        "import { balance } from \"../ledger/index.ts\"\n\n/** Uses ledger, which platform may not. */\nexport const extra = (): number => balance(2)\n"
      )
      const engine = yield* make(map)
      const scoped = yield* engine.run({ root, baseRef: head })
      const full = yield* engine.run({ root })
      const forbidden = (findings: typeof full) =>
        findings.filter((finding) => finding.rule === "forbidden-dependency").map((finding) => finding.file)
      expect(forbidden(full)).toEqual(["src/billing/index.ts", "src/platform/extra.ts"])
      expect(forbidden(scoped)).toEqual(["src/platform/extra.ts"])
    }).pipe(Effect.provide(realLayer)))
})
