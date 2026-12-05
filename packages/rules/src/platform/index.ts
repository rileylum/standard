import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"
import { Files } from "./files.ts"
import { Git } from "./git.ts"
import { Process } from "./process.ts"

export { currentUser, FileError, Files } from "./files.ts"
export { Git, GitFailed, inFolders, seenFiles, worktreeFolders, worktreeLayout } from "./git.ts"
export type { TrackedWorktree } from "./git.ts"
export { type PackageBin, Process, ProcessFailed, type ProcessResult } from "./process.ts"

/** Process, Files and Git over Node, for the composition root and real-tool tests. */
export const layer: Layer.Layer<Process | Files | Git> = Layer.mergeAll(
  Files.layer,
  Git.layer.pipe(Layer.provideMerge(Process.layer))
).pipe(Layer.provide(NodeServices.layer))
