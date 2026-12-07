import { defineConfig } from "vitest/config"

const shared = ["**/node_modules/**", "**/dist/**", "fixtures/**"]

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts", "packages/*/test/**/*.test.ts"],
          exclude: [...shared, "**/*.real.test.ts"]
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
