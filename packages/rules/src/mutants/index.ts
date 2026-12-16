/**
 * mutants: which small changes to a branch's code its tests don't notice, from fallow mutation run in a scratch clone.
 * No other module imports this one; main.ts is its entry. This file is what main.ts and the module's tests reach it
 * through.
 */

export { cli } from "./cli.ts"
export { changed, isSource, isTestCode } from "./diff.ts"
export { forTests, outsideTheRepository } from "./env.ts"
export { decodeFallow } from "./fallow.ts"
export type { MutantResult, Mutated } from "./fallow.ts"
export { render } from "./report.ts"
export type { Report } from "./report.ts"
export { run } from "./run.ts"
export { children } from "./scope.ts"
