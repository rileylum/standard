import { Effect } from "effect"
import type { EngineFailed, Finding } from "../../findings/index.ts"
import { failure, relativeTo } from "../engine/index.ts"
import type { ToolCommand } from "../engine/index.ts"
import { Files, Process } from "../../platform/index.ts"
import type { ProcessResult } from "../../platform/index.ts"
import type { Engine } from "../../findings/index.ts"

export { checkTsconfig, decodeShown, drift, isSolution, rootFiles, Shown, showConfigArgs, SOLUTION_REFUSED, toJson } from "./tsconfig.ts"
export type { Base, Chain } from "./tsconfig.ts"

const ENGINE = "ts"

/**
 * TypeScript 7's compiler, from this package's own install; it has no JSON output, so its lines are parsed. tsc writes
 * files even with --noEmit, wherever the project's config points: a trace folder (generateTrace), turned off here, and
 * the build info of an incremental or composite project, which buildInfo sends to a folder of check's own.
 * --noCheck false keeps type checking on when the project's config sets noCheck (standard:tsconfig-drift reports it).
 */
export const command = (buildInfo: string): ToolCommand => ({
  bin: { pkg: "typescript", bin: "tsc" },
  args: [
    "-p",
    "tsconfig.json",
    "--noEmit",
    "--noCheck",
    "false",
    "--pretty",
    "false",
    "--generateTrace",
    "null",
    "--tsBuildInfoFile",
    buildInfo
  ]
})

const located = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/
const global = /^(error|warning) (TS\d+): (.*)$/
const continuation = /^\s+\S/

const failed = failure(ENGINE)

/** One line of tsc's output: a new diagnostic, more text for the one before it, or something tsc doesn't print. */
type Line =
  | { readonly kind: "finding"; readonly finding: Finding }
  | { readonly kind: "more"; readonly text: string }
  | { readonly kind: "unreadable" }

const readLine = (line: string, root: string): Line => {
  const at = located.exec(line)
  if (at !== null) {
    const finding: Finding = {
      engine: ENGINE,
      rule: "type-error",
      file: relativeTo(root, at[1] ?? ""),
      line: Number(at[2]),
      col: Number(at[3]),
      severity: "error",
      message: `${at[5]}: ${at[6]}`
    }
    return { kind: "finding", finding }
  }
  const top = global.exec(line)
  if (top !== null) {
    const finding: Finding = {
      engine: ENGINE,
      rule: "type-error",
      file: "tsconfig.json",
      severity: "error",
      message: `${top[2]}: ${top[3]}`
    }
    return { kind: "finding", finding }
  }
  return continuation.test(line) ? { kind: "more", text: line.trim() } : { kind: "unreadable" }
}

/** Turns tsc's output into ts:type-error findings; output it can't read is EngineFailed. */
export const decode = (result: ProcessResult, root: string): Effect.Effect<ReadonlyArray<Finding>, EngineFailed> =>
  Effect.suspend(() => {
    if (result.code !== 0 && result.code !== 1 && result.code !== 2) {
      return Effect.fail(failed(`tsc exited ${result.code}: ${result.stderr.trim() || result.stdout.trim()}`))
    }
    const findings: Array<Finding> = []
    for (const line of result.stdout.split(/\r?\n/).filter((text) => text.trim() !== "")) {
      const read = readLine(line, root)
      const last = findings.at(-1)
      if (read.kind === "finding") {
        findings.push(read.finding)
      } else if (read.kind === "more" && last !== undefined) {
        findings[findings.length - 1] = { ...last, message: `${last.message}\n${read.text}` }
      } else {
        return Effect.fail(failed(`unreadable tsc output: ${line}`))
      }
    }
    if (result.code !== 0 && findings.length === 0) {
      return Effect.fail(failed(`tsc exited ${result.code} without diagnostics: ${result.stderr.trim()}`))
    }
    return Effect.succeed(findings)
  })

/**
 * Type-checks the whole project; it never narrows, because a changed export breaks files nobody edited. Each run's
 * build info goes to a new temporary folder, so neither the project's tree nor an old build info is ever used.
 */
export const make: Effect.Effect<Engine, never, Process | Files> = Effect.gen(function*() {
  const process = yield* Process
  const files = yield* Files
  return {
    name: ENGINE,
    run: (ctx) =>
      Effect.scoped(
        files.tempDirectory.pipe(
          Effect.flatMap((dir) => {
            const { args, bin } = command(`${dir}/tsc.tsbuildinfo`)
            return process.runBin(bin, args, ctx.root)
          }),
          Effect.mapError((error) => failed(error.message))
        )
      ).pipe(Effect.flatMap((result) => decode(result, ctx.root)))
  }
})
