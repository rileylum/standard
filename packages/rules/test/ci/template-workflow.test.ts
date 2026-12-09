import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Path } from "effect"
import { packageDir, realLayer } from "../support/index.ts"

/**
 * The CI a project gets from the template, read unrendered from template/.github/workflows/ci.yml: a plain file
 * Copier copies verbatim, what triggers it, what each job runs, and what the template job says (design P1, P3, P7,
 * P8, P9, P11, P12). Also the template README's CI section.
 */

const template = Effect.gen(function*() {
  const path = yield* Path.Path
  return path.resolve(packageDir, "../../template")
})

const readTemplate = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(path.join(yield* template, file))
  }).pipe(Effect.orDie)

const existsInTemplate = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.exists(path.join(yield* template, file))
  }).pipe(Effect.orDie)

const WORKFLOW = ".github/workflows/ci.yml"
const workflow = readTemplate(WORKFLOW)

/** The text of each job under jobs:, by name. */
const jobsOf = (text: string): Record<string, string> => {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length)
  const parts = body.split(/^ {2}(?=[\w-]+:\s*$)/m).filter((part) => part.trim() !== "")
  return Object.fromEntries(parts.map((part) => [part.slice(0, part.indexOf(":")), part]))
}

/** The top-level block that starts with name:, up to the next top-level key. */
const block = (text: string, name: string) => text.match(new RegExp(`^${name}:\\n((?: .*\\n|\\n)*)`, "m"))?.[1] ?? ""

layer(realLayer)("template/.github/workflows/ci.yml", (it) => {
  it.effect("is a plain file, not .jinja, so Copier copies its ${{ }} expressions verbatim", () =>
    Effect.gen(function*() {
      expect(yield* existsInTemplate(WORKFLOW)).toBe(true)
      expect(yield* existsInTemplate(`${WORKFLOW}.jinja`)).toBe(false)
      expect(yield* workflow).toContain("${{")
    }))

  it.effect("runs on pull requests, pushes to main, weekly and by hand", () =>
    Effect.gen(function*() {
      const on = block(yield* workflow, "on")
      expect(on).toMatch(/^ {2}pull_request:\s*$/m)
      expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]$/m)
      expect(on).toMatch(/^ {2}schedule:\n(?: {4}#.*\n)* {4}- cron: "0 6 \* \* 1"$/m)
      expect(on).toMatch(/^ {2}workflow_dispatch:\s*$/m)
    }))

  it.effect("is read-only: permissions grant contents: read", () =>
    Effect.gen(function*() {
      expect(block(yield* workflow, "permissions")).toBe("  contents: read\n\n")
    }))

  it.effect("has the jobs verify and template, each on ubuntu-24.04 with the whole history checked out", () =>
    Effect.gen(function*() {
      const jobs = jobsOf(yield* workflow)
      expect(Object.keys(jobs).sort()).toEqual(["template", "verify"])
      for (const job of Object.values(jobs)) {
        expect(job).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m)
        expect(job).toContain("fetch-depth: 0")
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

  it.effect("verify skips the weekly run, and installs frozen, checks, tests and builds on node 24", () =>
    Effect.gen(function*() {
      const verify = jobsOf(yield* workflow).verify ?? ""
      expect(verify).toContain("if: github.event_name != 'schedule'")
      expect(verify).toContain("node-version: 24")
      expect(verify).toMatch(/run: pnpm install --frozen-lockfile$/m)
      expect(verify).toMatch(/^\s+pnpm check$/m)
      expect(verify).toMatch(/run: pnpm test$/m)
      expect(verify).toMatch(/run: pnpm build$/m)
    }))

  it.effect("a push measures growth from the previous tip, and leaves out --base when before is all zeros", () =>
    Effect.gen(function*() {
      const verify = jobsOf(yield* workflow).verify ?? ""
      expect(verify).toContain("BEFORE: ${{ github.event_name == 'push' && github.event.before || '' }}")
      expect(verify).toContain(`[ "$BEFORE" != "${"0".repeat(40)}" ]`)
      expect(verify).toContain(`pnpm check --base "$BEFORE"`)
    }))

  it.effect("verify's pnpm comes from the project's packageManager, not a version: input (R4)", () =>
    Effect.gen(function*() {
      const verify = jobsOf(yield* workflow).verify ?? ""
      expect(verify).toContain("uses: pnpm/action-setup@")
      expect(verify).not.toMatch(/^\s+version:/m)
      const manifest = yield* readTemplate("package.json.jinja")
      expect(manifest).toContain(`"packageManager": "pnpm@10.32.1"`)
    }))

})

layer(realLayer)("template/.github/workflows/ci.yml: the template job", (it) => {
  it.effect("template runs copier check-update --output-format json on Copier 9.19.1, and fails only on the weekly run", () =>
    Effect.gen(function*() {
      const job = jobsOf(yield* workflow).template ?? ""
      expect(job).not.toContain("if:")
      expect(job).toContain("uvx --from copier==9.19.1 copier check-update --output-format json")
      expect(job).not.toContain("check-update -q")
      expect(job.split(`if [ "$EVENT" = "schedule" ]; then\n                exit 1`).length - 1).toBe(2)
    }))

  it.effect("template's setup-uv doesn't cache: no Python files to key it on, so it would warn on every run", () =>
    Effect.gen(function*() {
      const job = jobsOf(yield* workflow).template ?? ""
      expect(job).toMatch(/^ {6}- uses: astral-sh\/setup-uv@.*\n {8}with:\n {10}enable-cache: false$/m)
    }))

  it.effect("template is behind only on exit 0 with update_available true; anything else is couldn't check (R3)", () =>
    Effect.gen(function*() {
      const job = jobsOf(yield* workflow).template ?? ""
      expect(job).toContain(`if [ "$status" = 0 ]; then`)
      expect(job).toContain("jq -r '.update_available'")
      expect(job).toMatch(/^ +true\)$/m)
      expect(job).toMatch(/^ +false\)$/m)
      expect(job).toMatch(/^ +\*\)$/m)
    }))

  it.effect("couldn't check fails the weekly run as well as warning (R2)", () =>
    Effect.gen(function*() {
      const job = jobsOf(yield* workflow).template ?? ""
      const couldnt = job.slice(job.indexOf("*)"))
      expect(couldnt).toContain("Couldn't check the template:")
      expect(couldnt).toContain(`if [ "$EVENT" = "schedule" ]; then\n                exit 1`)
    }))

  it.effect("template says each outcome in the design's words", () =>
    Effect.gen(function*() {
      const job = jobsOf(yield* workflow).template ?? ""
      expect(job).toContain("Template up to date.")
      expect(job).toContain("A newer template release exists: run copier update, then pnpm install and pnpm check.")
      expect(job).toContain(
        "Couldn't check the template: ${reason%.}. If .copier-answers.yml still has a git+ssh _src_path, change it to https://github.com/rileylum/standard.git by hand (see the 0.3.3 changelog)."
      )
      expect(job).toContain("grep -m 1 'fatal:'")
      expect(job).toContain(`reason="exit $status"`)
      expect(job).toContain("::warning::")
      expect(job).toContain(`>> "$GITHUB_STEP_SUMMARY"`)
    }))
})

layer(realLayer)("template/README.md.jinja", (it) => {
  it.effect("has a CI section naming both jobs, the weekly failure, the 60-day disable and required checks", () =>
    Effect.gen(function*() {
      const readme = yield* readTemplate("README.md.jinja")
      const section = readme.slice(readme.indexOf("\n## CI\n"), readme.indexOf("\n## Update\n"))
      expect(section).toContain("## CI")
      expect(section).toContain("`verify`")
      expect(section).toContain("`template`")
      expect(section).toContain("weekly")
      expect(section).toContain("60 days")
      expect(section).toContain("repository setting")
    }))

  it.effect("the create command makes the branch main, which CI's growth check and push trigger expect (R5)", () =>
    Effect.gen(function*() {
      const readme = yield* readTemplate("README.md.jinja")
      expect(readme).toContain("git init -b main && pnpm install")
      expect(readme).not.toMatch(/git init &&/)
    }))

  it.effect("the CI and Update sections name standard_source and the -d that moves the pin to HTTPS (R11)", () =>
    Effect.gen(function*() {
      const readme = yield* readTemplate("README.md.jinja")
      const ci = readme.slice(readme.indexOf("\n## CI\n"), readme.indexOf("\n## Update\n"))
      const update = readme.slice(readme.indexOf("\n## Update\n"))
      for (const section of [ci, update]) {
        expect(section).toContain("`standard_source`")
        expect(section).toContain("-d standard_source=git+https://github.com/rileylum/standard.git")
      }
    }))

  it.effect("the weekly failure emails whoever last changed the workflow's schedule, not you (R12)", () =>
    Effect.gen(function*() {
      const readme = yield* readTemplate("README.md.jinja")
      const ci = readme.slice(readme.indexOf("\n## CI\n"), readme.indexOf("\n## Update\n")).replaceAll(/\s+/g, " ")
      expect(ci).toContain("GitHub emails whoever last changed the workflow's schedule")
      expect(ci).not.toContain("GitHub emails you")
    }))
})
