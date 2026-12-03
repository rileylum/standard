import { recordedRuns } from "../../../platform/testing/index.ts"

/** Real runs of tsc on fixture copies, keyed by fixture name, with the root stored as /fixture. */
export const { recordings, recordingFile } = recordedRuns(import.meta.url, [
  "clean",
  "violations/ts-type-error",
  "violations/effect-floatingEffect"
])

/** Real runs of `tsc --showConfig` (showConfigArgs) on fixture copies, for the tsconfig check's decoder. */
export const { recordings: showConfigRecordings, recordingFile: showConfigRecordingFile } = recordedRuns(
  import.meta.url,
  ["clean", "violations/tsconfig-drift", "violations/untyped-file"],
  "recordings/show-config"
)
