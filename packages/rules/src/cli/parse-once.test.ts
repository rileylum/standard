import { NodeServices } from "@effect/platform-node"
import { afterEach, describe, expect, it, vi } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { Parser } from "yaml"
import { run } from "./index.ts"
import { doc, DOCS, platform, ROOT, withEngine } from "./testing/index.ts"

/**
 * One check run parses the root's pnpm-workspace.yaml once, for the package roots and the pins together. On an ordinary
 * file a second parse changes no finding, only the time the run takes, so no other test would notice one.
 */

/** Something for each of the two to find: a package root, and an override that isn't pinned. */
const YAML = "packages:\n  - apps/*\noverrides:\n  left-pad: ^1.0.0\n"

const testLayer = Layer.mergeAll(
  platform({
    untracked: ["apps/a/package.json"],
    files: {
      [`${ROOT}/apps/a/package.json`]: "{}\n",
      [`${ROOT}/pnpm-workspace.yaml`]: YAML,
      [`${DOCS}/rules/standard/unpinned-dependency.md`]: doc("standard:unpinned-dependency")
    }
  }),
  NodeServices.layer
)

afterEach(() => {
  vi.restoreAllMocks()
})

describe("run: the root's pnpm-workspace.yaml", () => {
  it.effect("is parsed once, for the package roots and the pins together", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        // Each call of spec's workspace() runs this once, on its text. A spy on workspace() itself needs a module mock or a
        // namespace import, and the lint refuses both.
        const parse = vi.spyOn(Parser.prototype, "parse")
        const code = yield* run(["--root", ROOT], d)
        expect(parse.mock.calls).toEqual([[YAML]])
        // Both read it: the engine got the package root, and the override is the run's only error.
        expect((yield* Ref.get(calls)).map((ctx) => ctx.packageRoots)).toEqual([["apps/a"]])
        expect(code).toBe(1)
      })).pipe(Effect.provide(testLayer)))
})
