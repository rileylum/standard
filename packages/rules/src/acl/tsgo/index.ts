import { Effect } from "effect"
import { type Engine, EngineFailed, type Finding } from "../../findings/index.ts"
import { type PackageBin, Process, type ProcessResult } from "../../platform/index.ts"

const ENGINE = "ts"

/** TypeScript 7's compiler, from this package's own install; it has no JSON output, so its lines are parsed. */
export const command: { readonly bin: PackageBin; readonly args: ReadonlyArray<string> } = {
  bin: { pkg: "typescript", bin: "tsc" },
  args: ["-p", "tsconfig.json", "--noEmit", "--pretty", "false"]
}

const located = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/
const global = /^(error|warning) (TS\d+): (.*)$/
const continuation = /^\s+\S/

const relative = (file: string, root: string): string => {
  const prefix = root.endsWith("/") ? root : `${root}/`
  return file.startsWith(prefix) ? file.slice(prefix.length) : file
}

const failed = (message: string) => new EngineFailed({ engine: ENGINE, message })

/** Turns tsc's output into ts:type-error findings; output it can't read is EngineFailed. */
export const decode = (result: ProcessResult, root: string): Effect.Effect<ReadonlyArray<Finding>, EngineFailed> =>
  Effect.suspend(() => {
    if (result.code !== 0 && result.code !== 1 && result.code !== 2) {
      return Effect.fail(failed(`tsc exited ${result.code}: ${result.stderr.trim() || result.stdout.trim()}`))
    }
    const findings: Array<Finding> = []
    for (const line of result.stdout.split(/\r?\n/)) {
      if (line.trim() === "") continue
      const at = located.exec(line)
      const top = at === null ? global.exec(line) : null
      const last = findings.at(-1)
      if (at !== null) {
        findings.push({
          engine: ENGINE,
          rule: "type-error",
          file: relative(at[1] ?? "", root),
          line: Number(at[2]),
          col: Number(at[3]),
          severity: "error",
          message: `${at[5]}: ${at[6]}`
        })
      } else if (top !== null) {
        findings.push({ engine: ENGINE, rule: "type-error", file: "tsconfig.json", severity: "error", message: `${top[2]}: ${top[3]}` })
      } else if (continuation.test(line) && last !== undefined) {
        findings[findings.length - 1] = { ...last, message: `${last.message}\n${line.trim()}` }
      } else {
        return Effect.fail(failed(`unreadable tsc output: ${line}`))
      }
    }
    if (result.code !== 0 && findings.length === 0) {
      return Effect.fail(failed(`tsc exited ${result.code} without diagnostics: ${result.stderr.trim()}`))
    }
    return Effect.succeed(findings)
  })

/** Type-checks the whole project; it never narrows, because a changed export breaks files nobody edited. */
export const make: Effect.Effect<Engine, never, Process> = Effect.gen(function*() {
  const process = yield* Process
  return {
    name: ENGINE,
    run: (ctx) =>
      process.runBin(command.bin, command.args, ctx.root).pipe(
        Effect.mapError((error) => failed(error.message)),
        Effect.flatMap((result) => decode(result, ctx.root))
      )
  }
})
