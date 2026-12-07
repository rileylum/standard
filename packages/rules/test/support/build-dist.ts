import { Console, Effect } from "effect"
import { layer, Process } from "../../src/platform/index.ts"
import { packageDir } from "./paths.ts"

/**
 * test:real's globalSetup: builds packages/rules/dist once per run, before any test file starts, so no file builds
 * it again while another copies or runs it. A failed build stops the run with tsc's output.
 */
const build = Effect.gen(function*() {
  const proc = yield* Process
  const result = yield* proc.runBin({ pkg: "typescript", bin: "tsc" }, ["-p", "tsconfig.build.json"], packageDir)
  if (result.code !== 0) {
    return yield* Effect.die(new Error(`build-dist: tsc -p tsconfig.build.json failed\n${result.stdout}${result.stderr}`))
  }
  yield* Console.log("build-dist: built packages/rules/dist")
}).pipe(Effect.orDie, Effect.provide(layer))

export default function setup(): Promise<void> {
  return Effect.runPromise(build)
}
