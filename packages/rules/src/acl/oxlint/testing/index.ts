import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import type { Engine, Finding } from "../../../findings/index.ts"
import printConfig from "./recordings/print-config.json" with { type: "json" }
import clean from "./recordings/clean.json" with { type: "json" }
import effectFloatingEffect from "./recordings/violations__effect-floatingEffect.json" with { type: "json" }
import tsTypeError from "./recordings/violations__ts-type-error.json" with { type: "json" }
import oxlintAntiSlopEffectNoManualEffectErrorTag from "./recordings/violations__oxlint-anti-slop-effect-no-manual-effect-error-tag.json" with { type: "json" }
import oxlintAntiSlopEffectNoManualTagComparison from "./recordings/violations__oxlint-anti-slop-effect-no-manual-tag-comparison.json" with { type: "json" }
import oxlintAntiSlopEffectNoManualTaggedConstruction from "./recordings/violations__oxlint-anti-slop-effect-no-manual-tagged-construction.json" with { type: "json" }
import oxlintAntiSlopEffectNoServiceConstructorImports from "./recordings/violations__oxlint-anti-slop-effect-no-service-constructor-imports.json" with { type: "json" }
import oxlintAntiSlopEffectPreferEffectMatch from "./recordings/violations__oxlint-anti-slop-effect-prefer-effect-match.json" with { type: "json" }
import oxlintAntiSlopNoModuleMocking from "./recordings/violations__oxlint-anti-slop-no-module-mocking.json" with { type: "json" }
import oxlintAntiSlopNoRuntimeTypeof from "./recordings/violations__oxlint-anti-slop-no-runtime-typeof.json" with { type: "json" }
import oxlintAntiSlopNoForbiddenSymbolName from "./recordings/violations__oxlint-anti-slop-no-shape-in-symbol-names.json" with { type: "json" }
import oxlintAntiSlopNoUnknownParameters from "./recordings/violations__oxlint-anti-slop-no-unknown-parameters.json" with { type: "json" }
import oxlintAntiSlopRequireSafetyCommentForTypeAssertion from "./recordings/violations__oxlint-anti-slop-require-safety-comment-for-type-assertion.json" with { type: "json" }
import oxlintEslintComplexity from "./recordings/violations__oxlint-eslint-complexity.json" with { type: "json" }
import oxlintEslintMaxDepth from "./recordings/violations__oxlint-eslint-max-depth.json" with { type: "json" }
import oxlintEslintMaxLines from "./recordings/violations__oxlint-eslint-max-lines.json" with { type: "json" }
import oxlintEslintMaxLinesPerFunction from "./recordings/violations__oxlint-eslint-max-lines-per-function.json" with { type: "json" }
import oxlintEslintMaxParams from "./recordings/violations__oxlint-eslint-max-params.json" with { type: "json" }
import oxlintEslintNoConsole from "./recordings/violations__oxlint-eslint-no-console.json" with { type: "json" }
import oxlintEslintNoRestrictedGlobals from "./recordings/violations__oxlint-eslint-no-restricted-globals.json" with { type: "json" }
import oxlintEslintNoRestrictedImports from "./recordings/violations__oxlint-eslint-no-restricted-imports.json" with { type: "json" }
import oxlintEslintNoRestrictedProperties from "./recordings/violations__oxlint-eslint-no-restricted-properties.json" with { type: "json" }
import oxlintStandardNoExportAll from "./recordings/violations__oxlint-standard-no-export-all.json" with { type: "json" }
import oxlintStandardNoRootReexport from "./recordings/violations__oxlint-standard-no-root-reexport.json" with { type: "json" }

/** Real runs of oxlint with the preset on fixture copies, keyed by fixture name, with the root stored as /fixture. */
export const recordings = {
  clean,
  "violations/effect-floatingEffect": effectFloatingEffect,
  "violations/ts-type-error": tsTypeError,
  "violations/oxlint-anti-slop-effect-no-manual-effect-error-tag": oxlintAntiSlopEffectNoManualEffectErrorTag,
  "violations/oxlint-anti-slop-effect-no-manual-tag-comparison": oxlintAntiSlopEffectNoManualTagComparison,
  "violations/oxlint-anti-slop-effect-no-manual-tagged-construction": oxlintAntiSlopEffectNoManualTaggedConstruction,
  "violations/oxlint-anti-slop-effect-no-service-constructor-imports": oxlintAntiSlopEffectNoServiceConstructorImports,
  "violations/oxlint-anti-slop-effect-prefer-effect-match": oxlintAntiSlopEffectPreferEffectMatch,
  "violations/oxlint-anti-slop-no-module-mocking": oxlintAntiSlopNoModuleMocking,
  "violations/oxlint-anti-slop-no-runtime-typeof": oxlintAntiSlopNoRuntimeTypeof,
  "violations/oxlint-anti-slop-no-shape-in-symbol-names": oxlintAntiSlopNoForbiddenSymbolName,
  "violations/oxlint-anti-slop-no-unknown-parameters": oxlintAntiSlopNoUnknownParameters,
  "violations/oxlint-anti-slop-require-safety-comment-for-type-assertion": oxlintAntiSlopRequireSafetyCommentForTypeAssertion,
  "violations/oxlint-eslint-complexity": oxlintEslintComplexity,
  "violations/oxlint-eslint-max-depth": oxlintEslintMaxDepth,
  "violations/oxlint-eslint-max-lines": oxlintEslintMaxLines,
  "violations/oxlint-eslint-max-lines-per-function": oxlintEslintMaxLinesPerFunction,
  "violations/oxlint-eslint-max-params": oxlintEslintMaxParams,
  "violations/oxlint-eslint-no-console": oxlintEslintNoConsole,
  "violations/oxlint-eslint-no-restricted-globals": oxlintEslintNoRestrictedGlobals,
  "violations/oxlint-eslint-no-restricted-imports": oxlintEslintNoRestrictedImports,
  "violations/oxlint-eslint-no-restricted-properties": oxlintEslintNoRestrictedProperties,
  "violations/oxlint-standard-no-export-all": oxlintStandardNoExportAll,
  "violations/oxlint-standard-no-root-reexport": oxlintStandardNoRootReexport
} as const

export type RecordedFixture = keyof typeof recordings

/** The file a fixture's recording lives in, for test:real to rewrite under RECORD=1. */
export const recordingFile = (fixture: RecordedFixture): string =>
  fileURLToPath(new URL(`./recordings/${fixture.replace("/", "__")}.json`, import.meta.url))

/**
 * `oxlint --print-config` with the preset, cut down to the rules at the top level and in each override (the rest
 * names this machine's paths). The catalog test and oxlint/gen-inherited.ts read it.
 */
export const printConfigRecording = printConfig

export const printConfigFile: string = fileURLToPath(new URL("./recordings/print-config.json", import.meta.url))

/** An engine that returns the given findings, for tests of the stages after it. */
export const fake = (findings: ReadonlyArray<Finding> = []): Engine => ({
  name: "oxlint",
  run: () => Effect.succeed(findings)
})
