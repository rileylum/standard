import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import type { Engine, Finding } from "../../../findings/index.ts"
import clean from "./recordings/clean.json" with { type: "json" }
import effectFloatingEffect from "./recordings/violations__effect-floatingEffect.json" with { type: "json" }
import tsTypeError from "./recordings/violations__ts-type-error.json" with { type: "json" }

/** Real runs of the tool on fixture copies, keyed by fixture name, with the root stored as /fixture. */
export const recordings = {
  clean,
  "violations/ts-type-error": tsTypeError,
  "violations/effect-floatingEffect": effectFloatingEffect
} as const

export type RecordedFixture = keyof typeof recordings

/** The file a fixture's recording lives in, for test:real to rewrite under RECORD=1. */
export const recordingFile = (fixture: RecordedFixture): string =>
  fileURLToPath(new URL(`./recordings/${fixture.replace("/", "__")}.json`, import.meta.url))

/** An engine that returns the given findings, for tests of the stages after it. */
export const fake = (findings: ReadonlyArray<Finding> = []): Engine => ({
  name: "effect",
  run: () => Effect.succeed(findings)
})
