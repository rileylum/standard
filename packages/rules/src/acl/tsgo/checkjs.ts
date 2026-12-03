import { Effect } from "effect"
import { Files } from "../../platform/index.ts"
import { failure } from "../engine/index.ts"

/**
 * Which JavaScript files tsc takes but doesn't type-check. With allowJs alone, tsc takes a .js file into the program
 * and checks nothing in it; it type-checks JavaScript only under checkJs, or in a file whose leading comments hold
 * // @ts-check (R20).
 */

const JAVASCRIPT = /\.[cm]?js$/u

/** TypeScript's pragma: //, or ///, then @ts-check, then nothing or whitespace (@ts-checked isn't it). */
const PRAGMA = /^\/\/\/?\s*@ts-check(?:\s|$)/u

/** Where a line of the file's head stands: still in its leading comments, past them, or at the pragma. */
type Head = "comment" | "code" | "pragma"

const headLine = (line: string): Head => {
  if (PRAGMA.test(line)) {
    return "pragma"
  }
  return line === "" || line.startsWith("//") ? "comment" : "code"
}

/**
 * Whether the file's leading comments hold // @ts-check, as TypeScript reads them: after an optional shebang, among
 * the line and block comments before the first code.
 */
const hasTsCheck = (text: string): boolean => {
  const lines = text.replace(/^﻿/u, "").replace(/^#!.*/u, "").split("\n")
  let block = false
  for (const raw of lines) {
    const line = raw.trim()
    if (block || line.startsWith("/*")) {
      block = !line.includes("*/", block ? 0 : 2)
      continue
    }
    const head = headLine(line)
    if (head !== "comment") {
      return head === "pragma"
    }
  }
  return false
}

/** The JavaScript files among the given ones (relative to root) that tsc takes but doesn't type-check. */
export const uncheckedJs = (root: string, files: ReadonlyArray<string>, checkJs: boolean) =>
  Effect.gen(function*() {
    if (checkJs) {
      return []
    }
    const fs = yield* Files
    const scripts = files.filter((file) => JAVASCRIPT.test(file))
    const checked = yield* Effect.forEach(scripts, (file) => fs.read(`${root}/${file}`).pipe(Effect.map(hasTsCheck)), {
      concurrency: 8
    }).pipe(Effect.mapError((error) => failure("ts")(`can't read ${error.path}: ${error.message}`)))
    return scripts.filter((_, index) => checked[index] !== true)
  })
