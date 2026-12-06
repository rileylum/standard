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
 * The pass that lists the program's files and why each is in it (an include pattern, or an import from a file named),
 * without type-checking: the type-check's output doesn't say which files an import reaches. It writes nothing.
 */
const explainCommand: ToolCommand = {
  bin: { pkg: "typescript", bin: "tsc" },
  args: ["-p", "tsconfig.json", "--listFilesOnly", "--explainFiles"]
}

/** One way a file brought another into the program, as --explainFiles says it: `Imported via "<specifier>"`, say. */
interface Reach {
  /** The file that brought target in, relative to the root when under it. */
  readonly from: string
  readonly target: string
  readonly via: string
}

/** A reason line that names the file it came from, with tsc's optional packageId after it. */
const FROM_FILE = /^\s+(.+?) from file '(.+?)'(?: with packageId '.*')?$/u

/**
 * Every file-to-file reach in --explainFiles output: each file's path on a line of its own (relative to the root, or
 * absolute), then its reasons indented under it.
 */
const reachesOf = (stdout: string, root: string): ReadonlyArray<Reach> => {
  const found: Array<Reach> = []
  let target: string | undefined
  for (const line of stdout.split(/\r?\n/u).filter((text) => text.trim() !== "")) {
    if (!/^\s/u.test(line)) {
      target = relativeTo(root, line.trim())
      continue
    }
    const from = FROM_FILE.exec(line)
    if (from !== null && target !== undefined) {
      found.push({ from: relativeTo(root, from[2] ?? ""), target, via: from[1] ?? "" })
    }
  }
  return found
}

/** The worktree folder (relative to the root) a path lies in, if any. */
const folderOf = (worktrees: ReadonlyArray<string>, rel: string): string | undefined =>
  worktrees.find((folder) => rel.startsWith(`${folder}/`))

/** A path the project holds: under the root, and in no worktree's folder. */
const inProject = (worktrees: ReadonlyArray<string>, rel: string): boolean =>
  !rel.startsWith("../") && !rel.startsWith("/") && folderOf(worktrees, rel) === undefined

/**
 * standard:worktree-import (design R1, review 2): one finding per project file that brings a file inside a linked
 * worktree under the root into the program, by an import or a reference. check leaves a worktree out as another
 * checkout, so code the project runs from one would go unlinted and outside the map. An import from one worktree file
 * to another is the worktree's own business. tsc reads a folder whatever .gitignore says, which fallow can't. Output
 * from an exit other than 0 is EngineFailed.
 */
export const decodeWorktreeImports = (
  result: ProcessResult,
  root: string,
  worktrees: ReadonlyArray<string>
): Effect.Effect<ReadonlyArray<Finding>, EngineFailed> => {
  if (result.code !== 0) {
    return Effect.fail(failed(`tsc --listFilesOnly exited ${result.code}: ${result.stderr.trim() || result.stdout.trim()}`))
  }
  const seen = new Set<string>()
  return Effect.succeed(reachesOf(result.stdout, root).flatMap(({ from, target, via }): ReadonlyArray<Finding> => {
    const folder = folderOf(worktrees, target)
    const key = JSON.stringify([from, target])
    if (folder === undefined || !inProject(worktrees, from) || seen.has(key)) {
      return []
    }
    seen.add(key)
    return [{
      engine: "standard",
      rule: "worktree-import",
      file: from,
      severity: "error",
      message: `${from} brings in ${target} (${via.charAt(0).toLowerCase()}${via.slice(1)}), which is inside ${folder}/, ` +
        "a linked git worktree: another checkout of the project, which check leaves out."
    }]
  }))
}

/**
 * Type-checks the whole project; it never narrows, because a changed export breaks files nobody edited. Each run's
 * build info goes to a new temporary folder, so neither the project's tree nor an old build info is ever used. With
 * worktrees under the root (ctx.worktrees), a second tsc pass lists what the program reaches, for
 * standard:worktree-import; with none, it doesn't run.
 */
export const make: Effect.Effect<Engine, never, Process | Files> = Effect.gen(function*() {
  const process = yield* Process
  const files = yield* Files
  const typeCheck = (root: string) =>
    Effect.scoped(
      files.tempDirectory.pipe(
        Effect.flatMap((dir) => {
          const { args, bin } = command(`${dir}/tsc.tsbuildinfo`)
          return process.runBin(bin, args, root)
        }),
        Effect.mapError((error) => failed(error.message))
      )
    ).pipe(Effect.flatMap((result) => decode(result, root)))
  const worktreeImports = (root: string, worktrees: ReadonlyArray<string>) =>
    worktrees.length === 0
      ? Effect.succeed([])
      : process.runBin(explainCommand.bin, explainCommand.args, root).pipe(
        Effect.mapError((error) => failed(error.message)),
        Effect.flatMap((result) => decodeWorktreeImports(result, root, worktrees))
      )
  return {
    name: ENGINE,
    run: (ctx) =>
      Effect.all([typeCheck(ctx.root), worktreeImports(ctx.root, ctx.worktrees ?? [])], { concurrency: "unbounded" }).pipe(
        Effect.map(([types, imports]) => [...types, ...imports])
      )
  }
})
