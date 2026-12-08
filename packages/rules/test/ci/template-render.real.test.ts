import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path } from "effect"
import { packageDir, Project, realLayer, runOnce } from "../support/index.ts"

/**
 * A project rendered from the template carries its CI: the workflow arrives byte for byte, the verify job's steps
 * pass in the render as the workflow runs them (CI=true, the project's own scripts), and the template job's
 * check-update finds the render current. The render's source is a git+file:// clone, so this proves the render
 * and the update check, not installing over HTTPS.
 */

const WORKFLOW = ".github/workflows/ci.yml"

/** Runs a command in the render with CI=true, as Actions does, and expects exit 0, showing its output if not. */
const asCi = (cmd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const run = yield* runOnce(cmd, args, yield* Project, { CI: "true" })
    expect({ command: [cmd, ...args].join(" "), code: run.code, output: run.code === 0 ? "" : `${run.stdout}${run.stderr}` })
      .toEqual({ command: [cmd, ...args].join(" "), code: 0, output: "" })
  })

layer(Layer.provideMerge(Project.layer, realLayer), { timeout: "5 minutes", excludeTestServices: true })("a rendered project's CI", (it) => {
  it.effect("the rendered .github/workflows/ci.yml equals the template's file byte for byte", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const rendered = yield* fs.readFile(path.join(yield* Project, WORKFLOW))
      const source = yield* fs.readFile(path.resolve(packageDir, "../../template", WORKFLOW))
      expect(Buffer.from(rendered).equals(Buffer.from(source))).toBe(true)
    }))

  it.effect("verify's steps pass with CI=true: install --frozen-lockfile, check, test, build", () =>
    Effect.gen(function*() {
      yield* asCi("pnpm", ["install", "--frozen-lockfile"])
      yield* asCi("pnpm", ["check"])
      yield* asCi("pnpm", ["test"])
      yield* asCi("pnpm", ["build"])
    }), 240_000)

  it.effect("template's copier check-update --output-format json says no update: the render is at the clone's tag", () =>
    Effect.gen(function*() {
      const args = ["--from", "copier==9.19.1", "copier", "check-update", "--output-format", "json"]
      const run = yield* runOnce("uvx", args, yield* Project, { CI: "true" })
      expect({ code: run.code, stderr: run.code === 0 ? "" : run.stderr }).toEqual({ code: 0, stderr: "" })
      expect(JSON.parse(run.stdout)).toMatchObject({ update_available: false })
    }), 120_000)
})
