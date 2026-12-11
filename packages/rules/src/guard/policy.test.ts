import { describe, expect, it } from "@effect/vitest"
import { classify, matches } from "./index.ts"

describe("policy: classify (design 5.2)", () => {
  it.each([
    [".standard/fallow.json", "Generated"],
    [".standard/fallow-edges.json", "Generated"],
    ["pnpm-lock.yaml", "Generated"],
    ["apps/ui/dist/index.js", "Generated"],
    ["tsconfig.tsbuildinfo", "Generated"],
    ["node_modules/.pnpm/x/index.js", "Generated"],
    ["node_modules/x/package.json", "Generated"],
    [".copier-answers.yml", "Generated"],
    [".standard/baseline.json", "Baseline"],
    ["standard.json", "Map"],
    ["package.json", "Config"],
    ["apps/server/package.json", "Config"],
    ["pnpm-workspace.yaml", "Config"],
    ["tsconfig.json", "Config"],
    ["apps/ui/tsconfig.app.json", "Config"],
    ["apps/ui/vite.config.ts", "Config"],
    ["vitest.config.mjs", "Config"],
    [".gitignore", "Config"],
    [".claude/settings.json", "Guard wiring"],
    [".claude/settings.local.json", "Guard wiring"],
    [".codex/hooks.json", "Guard wiring"],
    ["AGENTS.md", "Guard wiring"],
    ["CLAUDE.md", "Guard wiring"],
    ["apps/x/src/hello/hello.test.ts", "Tests"],
    ["src/platform/testing/index.ts", "Tests"],
    ["test/support/skeleton.ts", "Tests"],
    ["fixtures/violations/x/a.ts", "Tests"],
    ["docs/adr/guards.md", "ADRs"],
    // The standard's own test names and Vitest's (fix 2): .spec, and every extension.
    ["src/a.spec.ts", "Tests"],
    ["src/a.test.mts", "Tests"],
    ["src/a.test.cts", "Tests"],
    ["src/a.spec.js", "Tests"],
    ["apps/ui/src/card.test.tsx", "Tests"],
    ["vitest.config.cts", "Config"],
    // pnpm's own config, and ignore files at any depth (fix 4): one can make a failing check pass, the other hide a file.
    [".npmrc", "Config"],
    ["apps/server/.npmrc", "Config"],
    [".pnpmfile.cjs", "Config"],
    ["lib/.gitignore", "Config"],
    [".ignore", "Config"],
    ["src/.ignore", "Config"],
    // GitHub's config, all of the root's .github/: the CI that judges every change. Its entry comes before Tests, so
    // its test and fixtures folders are owned too, and before Generated (fix 1): a committed action's dist/ is code CI
    // runs, and Stop lets Generated paths through.
    [".github/workflows/ci.yml", "Config"],
    [".github/CODEOWNERS", "Config"],
    [".github/dependabot.yml", "Config"],
    [".github/workflows/test/a.yml", "Config"],
    [".github/fixtures/a.yml", "Config"],
    [".github/dist/a", "Config"],
    [".github/actions/setup/dist/index.js", "Config"],
    // Snapshots, and test folders at any depth (fix 4).
    ["src/__snapshots__/a.test.ts.snap", "Tests"],
    ["apps/server/test/matchers.ts", "Tests"],
    [".git/config", "Git"],
    [".git/info/exclude", "Git"],
    [".git", "Git"],
    ["vendor/x/.git/HEAD", "Git"],
    ["src/git.ts", "Everything else"],
    ["src/a/b.ts", "Everything else"],
    ["apps/server/AGENTS.md", "Everything else"],
    ["docs/README.md", "Everything else"]
  ])("%s is %s", (rel, name) => {
    expect(classify(rel).name).toBe(name)
  })
})

describe("policy: matches", () => {
  it("* stays inside one folder and ** crosses folders", () => {
    expect(matches("src/a/b.ts", "src/*.ts")).toBe(false)
    expect(matches("src/b.ts", "src/*.ts")).toBe(true)
    expect(matches("src/a/b.ts", "src/**")).toBe(true)
  })

  it("** crosses folders whose names start with a dot, and a glob that spells the dot still matches exactly", () => {
    expect(matches("apps/.hidden/package.json", "**/package.json")).toBe(true)
    expect(matches(".claude/settings.json", ".claude/**")).toBe(true)
    expect(matches("claude/settings.json", ".claude/**")).toBe(false)
  })
})
