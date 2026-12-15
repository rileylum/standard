import { Schema } from "effect"

/** What the parts of mutants hand each other. */

/** mutants can't give a report. Its message goes to stderr on one line, and the exit code is 2. */
export class MutantsFailed extends Schema.TaggedError<MutantsFailed>()("MutantsFailed", { message: Schema.String }) {}

/** Lines of a file, first and last included, counted from 1. */
export type LineRange = readonly [first: number, last: number]

/** A file git's diff says changed, and its lines that are new in HEAD. */
export interface ChangedFile {
  readonly path: string
  readonly ranges: ReadonlyArray<LineRange>
}
