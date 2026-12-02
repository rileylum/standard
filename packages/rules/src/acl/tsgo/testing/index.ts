import { recordedRuns } from "../../../platform/testing/index.ts"

/** Real runs of tsc on fixture copies, keyed by fixture name, with the root stored as /fixture. */
export const { recordings, recordingFile } = recordedRuns(import.meta.url, [
  "clean",
  "violations/ts-type-error",
  "violations/effect-floatingEffect"
])
