import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import type { Engine, Finding } from "../../../findings/index.ts"
import edgesClean from "./recordings/edges__clean.json" with { type: "json" }
import edgesMapForbiddenImport from "./recordings/edges__violations__map-forbidden-import.json" with { type: "json" }
import clean from "./recordings/clean.json" with { type: "json" }
import fallowCodeDuplication from "./recordings/violations__fallow-code-duplication.json" with { type: "json" }
import fallowHighCognitiveComplexity from "./recordings/violations__fallow-high-cognitive-complexity.json" with {
  type: "json"
}
import fallowUnusedExport from "./recordings/violations__fallow-unused-export.json" with { type: "json" }
import mapForbiddenImport from "./recordings/violations__map-forbidden-import.json" with { type: "json" }
import mapMissingModule from "./recordings/violations__map-missing-module.json" with { type: "json" }
import mapTestReachesInternal from "./recordings/violations__map-test-reaches-internal.json" with { type: "json" }
import mapUnmappedFolder from "./recordings/violations__map-unmapped-folder.json" with { type: "json" }

/** Real runs of bare fallow on fixture copies, keyed by fixture name, with the root stored as /fixture. */
export const recordings = {
  clean,
  "violations/map-missing-module": mapMissingModule,
  "violations/map-unmapped-folder": mapUnmappedFolder,
  "violations/map-forbidden-import": mapForbiddenImport,
  "violations/map-test-reaches-internal": mapTestReachesInternal,
  "violations/fallow-high-cognitive-complexity": fallowHighCognitiveComplexity,
  "violations/fallow-code-duplication": fallowCodeDuplication,
  "violations/fallow-unused-export": fallowUnusedExport
} as const

/** Real runs of the edges pass (fallow architecture, every allow list empty) on fixture copies. */
export const edgesRecordings = {
  clean: edgesClean,
  "violations/map-forbidden-import": edgesMapForbiddenImport
} as const

export type RecordedFixture = keyof typeof recordings
export type RecordedEdgesFixture = keyof typeof edgesRecordings

/** The file a fixture's recording lives in, for test:real to rewrite under RECORD=1. */
export const recordingFile = (fixture: RecordedFixture, pass: "fallow" | "edges" = "fallow"): string =>
  fileURLToPath(new URL(`./recordings/${pass === "edges" ? "edges__" : ""}${fixture.replace("/", "__")}.json`, import.meta.url))

/** An engine that returns the given findings, for tests of the stages after it. */
export const fake = (findings: ReadonlyArray<Finding> = []): Engine => ({
  name: "fallow",
  run: () => Effect.succeed(findings)
})
