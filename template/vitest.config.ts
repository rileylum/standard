import { configDefaults, defineConfig } from "vitest/config"
import { worktreeExcludes } from "@standard/rules/vitest/index.js"

// A git worktree inside the project is another checkout of it, so its tests aren't run here.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ...worktreeExcludes(import.meta.dirname)] }
})
