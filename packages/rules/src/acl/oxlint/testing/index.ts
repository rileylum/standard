import { fileURLToPath } from "node:url"
import printConfig from "./recordings/print-config.json" with { type: "json" }
import { recordedRuns } from "../../../platform/testing/index.ts"

/** Real runs of oxlint with the preset on fixture copies, keyed by fixture name, with the root stored as /fixture. */
export const { recordings, recordingFile } = recordedRuns(import.meta.url, [
  "clean",
  "violations/effect-floatingEffect",
  "violations/ts-type-error",
  "violations/oxlint-anti-slop-effect-no-manual-effect-error-tag",
  "violations/oxlint-anti-slop-effect-no-manual-tag-comparison",
  "violations/oxlint-anti-slop-effect-no-manual-tagged-construction",
  "violations/oxlint-anti-slop-effect-no-service-constructor-imports",
  "violations/oxlint-anti-slop-effect-prefer-effect-match",
  "violations/oxlint-anti-slop-no-module-mocking",
  "violations/oxlint-anti-slop-no-runtime-typeof",
  "violations/oxlint-anti-slop-no-shape-in-symbol-names",
  "violations/oxlint-anti-slop-no-unknown-parameters",
  "violations/oxlint-anti-slop-require-safety-comment-for-type-assertion",
  "violations/oxlint-eslint-complexity",
  "violations/oxlint-eslint-max-depth",
  "violations/oxlint-eslint-max-lines",
  "violations/oxlint-eslint-max-lines-per-function",
  "violations/oxlint-eslint-max-params",
  "violations/oxlint-eslint-no-console",
  "violations/oxlint-eslint-no-restricted-globals",
  "violations/oxlint-eslint-no-restricted-imports",
  "violations/oxlint-eslint-no-restricted-properties",
  "violations/oxlint-standard-no-export-all",
  "violations/oxlint-standard-no-root-reexport"
])

export type RecordedFixture = keyof typeof recordings

/** Real runs of oxlint for the complexity reading (every function's cyclomatic count and NPath) on fixture copies. */
export const { recordings: complexityRecordings, recordingFile: complexityRecordingFile } = recordedRuns(
  import.meta.url,
  ["violations/fallow-high-cognitive-complexity", "violations/oxlint-eslint-complexity"],
  "complexity"
)

/**
 * `oxlint --print-config` with the preset, cut down to the rules at the top level and in each override (the rest
 * names this machine's paths). The docs-coverage test reads it, and oxlint/gen-inherited.ts its file.
 */
export const printConfigRecording = printConfig

export const printConfigFile: string = fileURLToPath(new URL("./recordings/print-config.json", import.meta.url))
