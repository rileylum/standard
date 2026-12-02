import { Effect } from "effect"
import { EngineFailed } from "../../findings/index.ts"
import type { Engine, Finding } from "../../findings/index.ts"
import { Process } from "../../platform/index.ts"
import type { PackageBin, ProcessResult } from "../../platform/index.ts"

/** What the engine adapters share: how a tool is run, how its paths become finding paths, and how it fails. */

/** A tool run from this package's own install: its bin and the arguments check passes it. */
export interface ToolCommand {
  readonly bin: PackageBin
  readonly args: ReadonlyArray<string>
}

/** Reads a tool's output into findings, with paths relative to root; output it can't read is EngineFailed. */
type Decode = (result: ProcessResult, root: string) => Effect.Effect<ReadonlyArray<Finding>, EngineFailed>

/** A tool's path as a finding's file: relative to the consumer root when it lies under it, else as the tool gave it. */
export const relativeTo = (root: string, file: string): string => {
  const prefix = root.endsWith("/") ? root : `${root}/`
  return file.startsWith(prefix) ? file.slice(prefix.length) : file
}

/** The EngineFailed constructor for one engine. */
export const failure = (engine: string) => (message: string): EngineFailed => new EngineFailed({ engine, message })

/**
 * An engine that runs its tool on the whole project and decodes the output. It ignores ctx.files and ctx.baseRef:
 * type-checking never narrows, because a changed export breaks files nobody edited.
 */
export const wholeProject = (name: string, command: ToolCommand, decode: Decode): Effect.Effect<Engine, never, Process> =>
  Effect.gen(function*() {
    const process = yield* Process
    const failed = failure(name)
    return {
      name,
      run: (ctx) =>
        process.runBin(command.bin, command.args, ctx.root).pipe(
          Effect.mapError((error) => failed(error.message)),
          Effect.flatMap((result) => decode(result, ctx.root))
        )
    }
  })
