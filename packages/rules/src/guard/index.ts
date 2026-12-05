/**
 * The guard: one harness-neutral core behind a bin that Claude Code and Codex hooks run (design 5.1). An adapter turns
 * a harness's hook payload into a GuardEvent, the core decides, and the adapter renders the Decision back. No other
 * module imports the guard; main.ts is its entry. This file is what the guard's tests reach it through.
 */

export { parse as parseClaude, render as renderClaude, replaced } from "./claude.ts"
export { operations, parse as parseCodex, render as renderCodex } from "./codex.ts"
export { Decision, GuardEvent, SessionState, WorktreeState } from "./model.ts"
export type { Edit } from "./model.ts"
export { classify, matches } from "./policy.ts"
export { postEdit } from "./post-edit.ts"
export { combine, preEdit } from "./pre-edit.ts"
export { run } from "./run.ts"
export { load } from "./session.ts"
export { stop } from "./stop.ts"
