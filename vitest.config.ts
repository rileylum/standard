import { defineConfig } from "vitest/config"

const shared = ["**/node_modules/**", "**/dist/**", "fixtures/**"]

/**
 * Tests that hold a read to a budget of CPU time. A thread's CPU time grows while the other thread on its core is busy,
 * so beside other tests it would grow with how many of them there are, and with the machine's load: these run by
 * themselves, in pnpm test:speed, and after the real tests in pnpm test:real. pnpm test, which the guard runs at Stop,
 * leaves them out.
 */
const budgets = ["packages/rules/src/spec/workspace-speed.test.ts", "packages/rules/src/cli/globs-speed.test.ts"]

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts", "packages/*/test/**/*.test.ts"],
          exclude: [...shared, "**/*.real.test.ts", ...budgets]
        }
      },
      {
        test: {
          name: "speed",
          include: budgets,
          exclude: shared,
          fileParallelism: false,
          // Groups run from the lowest order up, so in pnpm test:real this one starts once every real test has ended.
          sequence: { groupOrder: 1 }
        }
      },
      {
        test: {
          name: "real",
          include: ["packages/*/src/**/*.real.test.ts", "packages/*/test/**/*.real.test.ts"],
          exclude: shared,
          // Builds packages/rules/dist once per run, before any test file starts (design P4).
          globalSetup: ["packages/rules/test/support/build-dist.ts"],
          testTimeout: 120_000,
          hookTimeout: 120_000
        }
      }
    ]
  }
})
