import { dirname } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Process } from "../../src/platform/index.ts"
import { packageDir, realLayer } from "../support/index.ts"

/** P17: the package passes its own check. The repo's `pnpm check` runs the built check on packages/rules. */

const repoRoot = dirname(dirname(packageDir))

describe("the package's own check", () => {
  it.effect("pnpm check at the repo root exits 0", () =>
    Effect.gen(function*() {
      const process = yield* Process
      const build = yield* process.runBin({ pkg: "typescript", bin: "tsc" }, ["-p", "tsconfig.build.json"], packageDir)
      expect(build.code, build.stdout + build.stderr).toBe(0)
      // CI unset, as in the e2e tests, so the growth check's default doesn't follow the test runner's environment.
      const run = yield* process.run("env", ["-u", "CI", "pnpm", "--silent", "check"], repoRoot)
      expect(run.code, run.stdout + run.stderr).toBe(0)
    }).pipe(Effect.provide(realLayer)))
})
