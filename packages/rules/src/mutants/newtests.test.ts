import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { run } from "./index.ts"
import { commands, LOCKED, ONE, platformOf, reported, TWO } from "./testing/index.ts"
import type { Answer, Project, VitestCall } from "./testing/index.ts"

/** The tests a branch adds: which are new, whether fallow named each as a killer, and how each does over 10 runs. */

const OPTIONS = { base: "main", max: 60, project: Option.none<string>() }

const TEST_FILE = "src/a.test.ts"

/** A branch that changes only a test file. */
const changingTests = (vitest: (call: VitestCall) => Answer, more: Partial<Project> = {}): Project => ({
  head: { ...LOCKED, [TEST_FILE]: "new" },
  base: { ...LOCKED, [TEST_FILE]: "old" },
  changed: { [TEST_FILE]: "@@ -1 +1 @@" },
  vitest,
  ...more
})

/** What the report says of the new tests, and what vitest ran in HEAD's clone. */
const newTestsOf = (project: Project) =>
  Effect.gen(function*() {
    const { report } = yield* run(OPTIONS)
    const runs = (yield* commands).filter((line) => line.startsWith("vitest (head)"))
    return { ...report, runs }
  }).pipe(Effect.provide(platformOf(project)))

/** The results of HEAD's runs, one after another: the first lists the tests, and the next 10 are the new tests' own. */
const inTurn = (atBase: Answer, atHead: ReadonlyArray<Answer>) => {
  const left = [...atHead]
  return ({ at }: VitestCall): Answer => (at === "base" ? atBase : left.shift() ?? {})
}

const times = (count: number, answer: Answer): ReadonlyArray<Answer> => Array.from({ length: count }, () => answer)

const OLD: Answer = { tests: { [TEST_FILE]: { old: "passed" } } }
const BOTH: Answer = { tests: { [TEST_FILE]: { old: "passed", added: "passed" } } }
const ADDED = `${TEST_FILE}::group > added`

describe("run: new tests", () => {
  it.effect("R2-Fix 12: a branch that changes only tests still gets them: one whose id the merge-base hasn't is new, and its file runs 10 times", () =>
    Effect.gen(function*() {
      const { newTests, runs } = yield* newTestsOf(changingTests(inTurn(OLD, times(11, BOTH))))
      expect(newTests).toEqual([{ id: ADDED, file: TEST_FILE, runs: 10, failures: 0, incomplete: 0, namedAsKiller: false }])
      expect(runs).toEqual(Array.from({ length: 11 }, () => `vitest (head) run ${TEST_FILE}`))
    }))

  it.effect("no new id → none, and nothing runs 10 times", () =>
    Effect.gen(function*() {
      const { newTests, runs } = yield* newTestsOf(changingTests(inTurn(OLD, times(11, OLD))))
      expect(newTests).toEqual([])
      expect(runs).toHaveLength(1)
    }))

  it.effect("a test that fails in some of the 10 runs, or whose file gives no result in one, says so", () =>
    Effect.gen(function*() {
      const failing: Answer = { tests: { [TEST_FILE]: { old: "passed", added: "failed" } } }
      const retried: Answer = { tests: { [TEST_FILE]: { old: "passed", added: "passed on a retry" } } }
      const { newTests } = yield* newTestsOf(changingTests(inTurn(OLD, [BOTH, failing, retried, {}, ...times(7, BOTH)])))
      expect(newTests).toEqual([{ id: ADDED, file: TEST_FILE, runs: 9, failures: 2, incomplete: 1, namedAsKiller: false }])
    }))

  it.effect("two tests of one name stay apart, as fallow numbers them: the second is \"(2)\"", () =>
    Effect.gen(function*() {
      const twice: Answer = { tests: { [TEST_FILE]: { old: "passed", "added #1": "passed", "added #2": "passed" } } }
      const { newTests } = yield* newTestsOf(changingTests(inTurn(OLD, times(11, twice))))
      expect(newTests.map(({ id }) => id)).toEqual([ADDED, `${ADDED} (2)`])
    }))
})

describe("run: new tests, a file that fails is left out alone (review 2, For you 4)", () => {
  const OTHER = "src/b.test.ts"
  const both = (a: Record<string, string>, b: Record<string, string>): Answer => ({ tests: { [TEST_FILE]: a, [OTHER]: b }, code: 1 })
  const project = (vitest: (call: VitestCall) => Answer) =>
    changingTests(vitest, {
      head: { ...LOCKED, [TEST_FILE]: "new", [OTHER]: "new" },
      changed: { [TEST_FILE]: "@@ -1 +1 @@", [OTHER]: "@@ -1 +1 @@" }
    })

  it.effect("at HEAD: a file with a failing test is named, and the other file's new tests still count", () =>
    Effect.gen(function*() {
      const atHead = [both({ added: "passed" }, { broken: "failed" }), ...times(10, { tests: { [TEST_FILE]: { added: "passed" } } })]
      const { newTests, newTestsUnavailable, newTestsUnavailableFiles } = yield* newTestsOf(project(inTurn({ tests: {} }, atHead)))
      expect(newTestsUnavailable).toBeUndefined()
      expect(newTests.map(({ id }) => id)).toEqual([`${TEST_FILE}::group > added`])
      expect(newTestsUnavailableFiles).toEqual([{ file: OTHER, at: "head", reason: `${OTHER}::group > broken fails` }])
    }))

  it.effect("at the merge-base: a file that doesn't load is named, and none of its tests at HEAD count as new", () =>
    Effect.gen(function*() {
      const atBase: Answer = { tests: { [TEST_FILE]: {} }, broken: { [OTHER]: "SyntaxError: Unexpected token" }, code: 1 }
      const atHead = [{ tests: { [TEST_FILE]: { added: "passed" }, [OTHER]: { old: "passed" } } }, ...times(10, { tests: { [TEST_FILE]: { added: "passed" } } })]
      const { newTests, newTestsUnavailableFiles } = yield* newTestsOf(project(inTurn(atBase, atHead)))
      expect(newTests.map(({ id }) => id)).toEqual([`${TEST_FILE}::group > added`])
      expect(newTestsUnavailableFiles).toEqual([{ file: OTHER, at: "base", reason: "doesn't load: SyntaxError: Unexpected token" }])
    }))

  it.effect("a run that fails with no file to blame (a global setup that throws) gives no list at all", () =>
    Effect.gen(function*() {
      const { newTests, newTestsUnavailable } = yield* newTestsOf(changingTests(() => ({ tests: {}, code: 1, stderr: "Error: setup threw" })))
      expect(newTests).toEqual([])
      expect(newTestsUnavailable).toBe("vitest failed at HEAD: Error: setup threw")
    }))
})

describe("run: new tests, a file that fails outside its tests (review v4-1 Fix 5)", () => {
  const TEARDOWN = "Error: teardown boom"

  it.effect("in the 10 runs: an afterAll that throws, with every test passed, leaves the file out at HEAD, not 10 clean runs", () =>
    Effect.gen(function*() {
      const torn: Answer = { ...BOTH, failsOutside: { [TEST_FILE]: TEARDOWN }, code: 1 }
      const { newTests, newTestsUnavailableFiles } = yield* newTestsOf(changingTests(inTurn(OLD, [BOTH, ...times(10, torn)])))
      expect(newTests).toEqual([])
      expect(newTestsUnavailableFiles).toEqual([{ file: TEST_FILE, at: "head", reason: `fails outside its tests in 10 of 10 runs: ${TEARDOWN}` }])
    }))

  it.effect("in the run that finds them: the file is left out, named with vitest's message", () =>
    Effect.gen(function*() {
      const torn: Answer = { ...BOTH, failsOutside: { [TEST_FILE]: TEARDOWN }, code: 1 }
      const { newTests, newTestsUnavailableFiles } = yield* newTestsOf(changingTests(inTurn(OLD, [torn])))
      expect(newTests).toEqual([])
      expect(newTestsUnavailableFiles).toEqual([{ file: TEST_FILE, at: "head", reason: `fails outside its tests: ${TEARDOWN}` }])
    }))
})

describe("run: new tests, a run that fails with every assertion passed (review v4-2 Fix 6)", () => {
  it.effect("an unhandled error in the 10 runs (vitest exits 1, every test passed) leaves the file out at HEAD, not 10 clean runs", () =>
    Effect.gen(function*() {
      const unhandled: Answer = { ...BOTH, code: 1, stderr: "Error: Unhandled Rejection: boom" }
      const { newTests, newTestsUnavailableFiles } = yield* newTestsOf(changingTests(inTurn(OLD, [BOTH, ...times(9, BOTH), unhandled])))
      expect(newTests).toEqual([])
      expect(newTestsUnavailableFiles).toEqual([{
        file: TEST_FILE,
        at: "head",
        reason: "vitest failed with every test of the file passed in 1 of 10 runs: Error: Unhandled Rejection: boom"
      }])
    }))

  it.effect("a run that fails because a test failed counts as that test's failure, as before", () =>
    Effect.gen(function*() {
      const failing: Answer = { tests: { [TEST_FILE]: { old: "passed", added: "failed" } }, code: 1 }
      const { newTests, newTestsUnavailableFiles } = yield* newTestsOf(changingTests(inTurn(OLD, [BOTH, failing, ...times(9, BOTH)])))
      expect(newTests).toEqual([{ id: ADDED, file: TEST_FILE, runs: 10, failures: 1, incomplete: 0, namedAsKiller: false }])
      expect(newTestsUnavailableFiles).toEqual([])
    }))
})

describe("run: the related run (review v4-1 Fix 5 and 7)", () => {
  const SOURCE = "src/a.ts"
  const deleting: Project = {
    head: { ...LOCKED, [SOURCE]: "x", [TEST_FILE]: "y" },
    base: { ...LOCKED, [SOURCE]: "x", [TEST_FILE]: "y" },
    // The branch only deletes a line of the source file: a filter in front of a test.each list, say.
    changed: { [SOURCE]: "@@ -3 +2,0 @@" },
    vitest: ({ asked, at }) =>
      at === "base"
        ? { tests: { [TEST_FILE]: { one: "passed" } } }
        : { tests: { [TEST_FILE]: asked[0] === "related" ? { one: "passed" } : { one: "passed", two: "passed" } } }
  }

  it.effect("a source change that only deletes lines still runs it, and the new tests it finds count", () =>
    Effect.gen(function*() {
      const { newTests, runs, warnings } = yield* newTestsOf(deleting)
      expect(runs[0]).toBe(`vitest (head) related ${SOURCE}`)
      expect(newTests.map(({ id }) => id)).toEqual([`${TEST_FILE}::group > two`])
      expect(warnings).toEqual([])
    }))

  it.effect("one that fails outside any test file (a global setup that throws) is a warning", () =>
    Effect.gen(function*() {
      const { warnings } = yield* newTestsOf({
        ...deleting,
        vitest: ({ asked }) => (asked[0] === "related" ? { tests: {}, code: 1, stderr: "Error: globalSetup boom" } : { tests: {} })
      })
      expect(warnings).toEqual([
        "the related run failed outside any test file (Error: globalSetup boom): new tests that only it would find are missing"
      ])
    }))
})

describe("run: new tests, named as killers", () => {
  const SOURCE = "src/strong.ts"
  const STRONG_TEST = "src/strong.test.ts"
  const killed = (killer: string): Project => ({
    head: { ...LOCKED, [SOURCE]: "x", [STRONG_TEST]: "y" },
    changed: { [SOURCE]: "@@ -0,0 +1 @@", [STRONG_TEST]: "@@ -0,0 +1 @@" },
    fallow: () => reported({ ...ONE, mutants: [{ ...ONE.mutants[0], status: "killed", killed_by: killer }] }),
    vitest: ({ at }) => (at === "base" ? { tests: {} } : { tests: { [STRONG_TEST]: { adds: "passed", other: "passed" } } })
  })

  it.effect("fallow's killer id is matched as it is, and after the <project>:: it puts first with several projects", () =>
    Effect.gen(function*() {
      for (const killer of [`${STRONG_TEST}::group > adds`, `unit::${STRONG_TEST}::group > adds`]) {
        const { newTests } = yield* newTestsOf(killed(killer))
        expect(newTests.map(({ id, namedAsKiller }) => [id, namedAsKiller])).toEqual([
          [`${STRONG_TEST}::group > adds`, true],
          [`${STRONG_TEST}::group > other`, false]
        ])
      }
    }))

  it.effect("TWO's killers, from a real two-project run, name the first and the repeated test of one name", () =>
    Effect.gen(function*() {
      const TWICE = "src/twice.test.ts"
      const { newTests } = yield* newTestsOf({
        head: { ...LOCKED, "src/twice.ts": "x", [TWICE]: "y" },
        changed: { "src/twice.ts": "@@ -0,0 +1 @@", [TWICE]: "@@ -0,0 +1 @@" },
        fallow: () => reported(TWO),
        vitest: ({ at }) =>
          at === "base" ? { tests: {} } : { tests: { [TWICE]: { "doubles #1": "passed", "doubles #2": "passed" } }, topLevel: true }
      })
      expect(TWO.mutants.map(({ killed_by }) => killed_by)).toEqual([`one::${TWICE}::doubles`, `one::${TWICE}::doubles (2)`])
      expect(newTests.map(({ id, namedAsKiller }) => [id, namedAsKiller])).toEqual([[`${TWICE}::doubles`, true], [`${TWICE}::doubles (2)`, true]])
    }))

  it.effect("review v4-4: a test whose only kill is a test helper's mutant, which the report drops, is still named as a killer", () =>
    Effect.gen(function*() {
      const HELPER = "src/testing/helper.ts"
      const helperMutant = { ...ONE.mutants[0], file: HELPER, status: "killed", killed_by: ADDED }
      const { mutants, newTests } = yield* newTestsOf(changingTests(inTurn(OLD, times(11, BOTH)), {
        head: { ...LOCKED, [TEST_FILE]: "new", [HELPER]: "helper" },
        changed: { [TEST_FILE]: "@@ -1 +1 @@", [HELPER]: "@@ -0,0 +1 @@" },
        fallow: () => reported({ ...ONE, mutants: [helperMutant] })
      }))
      expect(mutants).toEqual([])
      expect(newTests.map(({ id, namedAsKiller }) => [id, namedAsKiller])).toEqual([[ADDED, true]])
    }))
})
