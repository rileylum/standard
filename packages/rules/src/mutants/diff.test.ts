import { describe, expect, it } from "@effect/vitest"
import { isSource, isTestCode } from "./index.ts"

/** Which changed files are code to mutate, and which can be tests. */

describe("isSource and isTestCode", () => {
  it("review v4-2 Fix 8: JSX is code like the rest, as vitest's default include, ?(c|m)[jt]s?(x), has it", () => {
    for (const path of ["src/a.ts", "src/a.tsx", "src/a.mts", "src/a.cts", "src/a.js", "src/a.jsx", "src/a.mjs", "src/a.cjs"]) {
      expect([path, isSource(path)]).toEqual([path, true])
    }
    for (const path of ["src/a.test.jsx", "src/a.spec.tsx", "src/a.test.mjs", "test/a.jsx"]) {
      expect([path, isSource(path), isTestCode(path)]).toEqual([path, false, true])
    }
  })

  it("leaves out what isn't code, and declaration files", () => {
    for (const path of ["README.md", "src/a.json", "src/a.d.ts", "src/a.css"]) {
      expect([path, isSource(path)]).toEqual([path, false])
    }
  })
})
