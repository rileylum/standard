import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Path } from "effect"
import { packageDir, realLayer } from "../support/index.ts"

/**
 * The standard repo's own CI, read as text from .github/workflows/ci.yml: what triggers it, what it may do, and the
 * steps each job runs (design P6, P8, P9, P11, P12).
 */

const workflow = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* fs.readFileString(path.resolve(packageDir, "../../.github/workflows/ci.yml"))
}).pipe(Effect.orDie)

/** The text of each job under jobs:, by name. */
const jobsOf = (text: string): Record<string, string> => {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length)
  const parts = body.split(/^ {2}(?=[\w-]+:\s*$)/m).filter((part) => part.trim() !== "")
  return Object.fromEntries(parts.map((part) => [part.slice(0, part.indexOf(":")), part]))
}

/** The top-level block that starts with name:, up to the next top-level key. */
const block = (text: string, name: string) => text.match(new RegExp(`^${name}:\\n((?: .*\\n|\\n)*)`, "m"))?.[1] ?? ""

layer(realLayer)(".github/workflows/ci.yml", (it) => {
  it.effect("runs on pull requests, pushes to main and by hand", () =>
    Effect.gen(function*() {
      const on = block(yield* workflow, "on")
      expect(on).toMatch(/^ {2}pull_request:\s*$/m)
      expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]$/m)
      expect(on).toMatch(/^ {2}workflow_dispatch:\s*$/m)
    }))

  it.effect("is read-only: permissions grant contents: read", () =>
    Effect.gen(function*() {
      expect(block(yield* workflow, "permissions")).toBe("  contents: read\n\n")
    }))

  it.effect("a newer run on the same PR cancels the older one; each push gets a group of its own, so none is cancelled (R8)", () =>
    Effect.gen(function*() {
      const concurrency = block(yield* workflow, "concurrency")
      expect(concurrency).toContain(
        "group: ${{ github.event_name == 'pull_request' && format('ci-{0}', github.ref) || format('ci-{0}', github.run_id) }}"
      )
      expect(concurrency).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}")
      expect(concurrency).not.toContain("cancel-in-progress: true")
    }))

  it.effect("has the jobs check-unit and real, each on ubuntu-24.04 with the whole history checked out", () =>
    Effect.gen(function*() {
      const jobs = jobsOf(yield* workflow)
      expect(Object.keys(jobs).sort()).toEqual(["check-unit", "real"])
      for (const job of Object.values(jobs)) {
        expect(job).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m)
        expect(job).toContain("fetch-depth: 0")
        expect(job).toContain("node-version: 24")
        expect(job).toContain("run: pnpm install --frozen-lockfile")
      }
    }))

  it.effect("pins every action to a full commit SHA with its version in a comment", () =>
    Effect.gen(function*() {
      const uses = [...(yield* workflow).matchAll(/uses: (.*)$/gm)].map(([, ref = ""]) => ref)
      expect(uses.length).toBeGreaterThan(0)
      for (const ref of uses) {
        expect(ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/)
      }
    }))

  it.effect("check-unit runs pnpm check and pnpm test; real runs pnpm test:real", () =>
    Effect.gen(function*() {
      const jobs = jobsOf(yield* workflow)
      expect(jobs["check-unit"]).toMatch(/^\s+pnpm check$/m)
      expect(jobs["check-unit"]).toMatch(/run: pnpm test$/m)
      expect(jobs.real).toMatch(/run: pnpm test:real\b/m)
    }))

  it.effect("real's setup-uv doesn't cache: no Python files to key it on, so it would warn on every run", () =>
    Effect.gen(function*() {
      const real = jobsOf(yield* workflow).real ?? ""
      expect(real).toMatch(/^ {6}- uses: astral-sh\/setup-uv@.*\n {8}with:\n {10}enable-cache: false$/m)
    }))

  it.effect("a push measures growth from the previous tip, and leaves out --base when before is all zeros", () =>
    Effect.gen(function*() {
      const check = jobsOf(yield* workflow)["check-unit"] ?? ""
      expect(check).toContain("BEFORE: ${{ github.event_name == 'push' && github.event.before || '' }}")
      expect(check).toContain(`[ "$BEFORE" != "${"0".repeat(40)}" ]`)
      expect(check).toContain(`pnpm check --base "$BEFORE"`)
    }))
})
