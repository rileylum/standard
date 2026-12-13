import { fileURLToPath } from "node:url"
import edgesClean from "./recordings/edges__clean.json" with { type: "json" }
import edgesMapForbiddenImport from "./recordings/edges__violations__map-forbidden-import.json" with { type: "json" }
import complexityHighCognitive from "./recordings/complexity__violations__fallow-high-cognitive-complexity.json" with {
  type: "json"
}
import complexityManyBranches from "./recordings/complexity__violations__oxlint-eslint-complexity.json" with { type: "json" }
import clean from "./recordings/clean.json" with { type: "json" }
import fallowDuplicateExportAlias from "./recordings/violations__fallow-duplicate-export-alias.json" with { type: "json" }
import fallowCodeDuplication from "./recordings/violations__fallow-code-duplication.json" with { type: "json" }
import fallowHighCognitiveComplexity from "./recordings/violations__fallow-high-cognitive-complexity.json" with {
  type: "json"
}
import fallowUnusedExport from "./recordings/violations__fallow-unused-export.json" with { type: "json" }
import mapForbiddenImport from "./recordings/violations__map-forbidden-import.json" with { type: "json" }
import mapMissingModule from "./recordings/violations__map-missing-module.json" with { type: "json" }
import mapSpecReachesInternal from "./recordings/violations__map-spec-reaches-internal.json" with { type: "json" }
import mapUnmappedConfig from "./recordings/violations__map-unmapped-config.json" with { type: "json" }
import mapTestReachesInternal from "./recordings/violations__map-test-reaches-internal.json" with { type: "json" }
import mapUnmappedFolder from "./recordings/violations__map-unmapped-folder.json" with { type: "json" }

/** Real runs of bare fallow on fixture copies, keyed by fixture name, with the root stored as /fixture. */
export const recordings = {
  clean,
  "violations/map-missing-module": mapMissingModule,
  "violations/map-unmapped-folder": mapUnmappedFolder,
  "violations/map-unmapped-config": mapUnmappedConfig,
  "violations/map-forbidden-import": mapForbiddenImport,
  "violations/map-test-reaches-internal": mapTestReachesInternal,
  "violations/map-spec-reaches-internal": mapSpecReachesInternal,
  "violations/fallow-high-cognitive-complexity": fallowHighCognitiveComplexity,
  "violations/fallow-code-duplication": fallowCodeDuplication,
  "violations/fallow-unused-export": fallowUnusedExport,
  "violations/fallow-duplicate-export-alias": fallowDuplicateExportAlias
} as const

/** Real runs of the edges pass (fallow architecture, every allow list empty) on fixture copies. */
export const edgesRecordings = {
  clean: edgesClean,
  "violations/map-forbidden-import": edgesMapForbiddenImport
} as const

/** Real runs of the complexity reading (fallow health, every function listed) on fixture copies. */
export const complexityRecordings = {
  "violations/fallow-high-cognitive-complexity": complexityHighCognitive,
  "violations/oxlint-eslint-complexity": complexityManyBranches
} as const

const PREFIX = { fallow: "", edges: "edges__", complexity: "complexity__" } as const

/** The file a fixture's recording lives in, for test:real to rewrite under RECORD=1. */
export const recordingFile = (fixture: string, pass: keyof typeof PREFIX = "fallow"): string =>
  fileURLToPath(new URL(`./recordings/${PREFIX[pass]}${fixture.replace("/", "__")}.json`, import.meta.url))
