import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Path } from "effect"
import { packageDir, realLayer } from "../support/index.ts"

/**
 * Where projects install from (design P2): the repo is public, so copier.yml's standard_source default and the
 * README's create command use HTTPS, which needs no key, and no git+ssh URL to this repo remains in either file.
 */

const readRoot = (file: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(path.resolve(packageDir, "../..", file))
  }).pipe(Effect.orDie)

const HTTPS_SOURCE = "git+https://github.com/rileylum/standard.git"
const SSH_SOURCE = "git+ssh://git@github.com/rileylum"

/** The standard_source question's block in copier.yml, up to the next top-level key. */
const question = (text: string, name: string) => text.match(new RegExp(`^${name}:\\n((?: .*\\n|\\n)*)`, "m"))?.[1] ?? ""

layer(realLayer)("the HTTPS source", (it) => {
  it.effect("copier.yml's standard_source defaults to the HTTPS URL", () =>
    Effect.gen(function*() {
      const block = question(yield* readRoot("copier.yml"), "standard_source")
      expect(block.match(/^ {2}default: (.*)$/m)?.[1]?.trim()).toBe(HTTPS_SOURCE)
    }))

  it.effect("no git+ssh URL to this repo remains in copier.yml or the README", () =>
    Effect.gen(function*() {
      expect(yield* readRoot("copier.yml")).not.toContain(SSH_SOURCE)
      expect(yield* readRoot("README.md")).not.toContain(SSH_SOURCE)
    }))

  it.effect("the README's create command copies from https://github.com/rileylum/standard.git", () =>
    Effect.gen(function*() {
      expect(yield* readRoot("README.md")).toMatch(
        /^uvx --from copier==[\d.]+ copier copy https:\/\/github\.com\/rileylum\/standard\.git my-app$/m
      )
    }))

  it.effect("the README's create command makes the branch main, which CI's growth check and push trigger expect", () =>
    Effect.gen(function*() {
      expect(yield* readRoot("README.md")).toMatch(/^cd my-app && git init -b main && pnpm install$/m)
    }))

  it.effect("the 0.3.3 upgrade edits _src_path first, so copier update needs no SSH key", () =>
    Effect.gen(function*() {
      const changelog = yield* readRoot("packages/rules/CHANGELOG.md")
      const upgrading = changelog.slice(changelog.indexOf("Upgrading: a project made before 0.3.3"), changelog.indexOf("## 0.3.2"))
      expect(upgrading.indexOf("_src_path")).toBeLessThan(upgrading.indexOf("copier update"))
      expect(upgrading).not.toContain("SSH to GitHub works")
    }))
})
