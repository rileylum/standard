import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { decode, missingEntries } from "./index.ts"
import type { StandardMap } from "./index.ts"

/** decode's and missingEntries' problems: each says where in standard.json, what's wrong and how to fix it. */

const invalidText = (json: string) => Effect.flip(decode(json))
const invalid = (map: object) => invalidText(JSON.stringify(map))
const problems = (map: object) => invalid(map).pipe(Effect.map((error) => error.problems))

describe("decode's map problems", () => {
  it.effect("a mayUse entry that names no declared module is MapInvalid", () =>
    Effect.gen(function*() {
      const error = yield* invalid({ modules: { billing: { path: "src/billing", mayUse: ["ledger"] } } })
      expect(error._tag).toBe("MapInvalid")
      expect(error.problems).toEqual([
        "modules.billing.mayUse names ledger, which is not a declared module. Fix the name, or declare ledger under modules."
      ])
    }))

  it.effect("a self-edge is MapInvalid", () =>
    Effect.gen(function*() {
      const error = yield* invalid({ modules: { billing: { path: "src/billing", mayUse: ["billing"] } } })
      expect(error.problems).toEqual([
        "modules.billing.mayUse lists billing itself. A module may always use its own files; remove it."
      ])
    }))

  it.effect("a module inside another, or two with one path, is MapInvalid", () =>
    Effect.gen(function*() {
      const nested = yield* invalid({
        modules: { acl: { path: "src/acl", mayUse: [] }, tsgo: { path: "src/acl/tsgo", mayUse: [] } }
      })
      expect(nested.problems).toEqual([
        "modules.tsgo.path (src/acl/tsgo) is inside modules.acl.path (src/acl). Modules don't nest: move tsgo out of " +
        "src/acl, or remove it and let acl own its files."
      ])
      const same = yield* invalid({ modules: { a: { path: "src/x", mayUse: [] }, b: { path: "src/x", mayUse: [] } } })
      expect(same.problems).toEqual([
        "modules.a.path and modules.b.path are both src/x. Each module has a folder of its own: change one path, or " +
        "merge the two modules."
      ])
    }))

  it.effect("an entry outside its module's folder, or on a file module, is MapInvalid", () =>
    Effect.gen(function*() {
      const outside = yield* invalid({ modules: { oxlint: { path: "oxlint", mayUse: [], entries: ["src/x.ts"] } } })
      expect(outside.problems).toEqual([
        "modules.oxlint.entries has src/x.ts, which is not inside oxlint/. An entry is a file in its own module's " +
        "folder: list it under the module that owns it."
      ])
      const file = yield* invalid({ modules: { main: { path: "src/main.ts", mayUse: [], entries: ["src/main.ts/x.js"] } } })
      expect(file.problems).toEqual([
        "modules.main.entries is set, but main is one file (src/main.ts), which is already an entry. Remove entries."
      ])
      expect((yield* invalid({ modules: { oxlint: { path: "oxlint", mayUse: [], entries: ["oxlint/../x.js"] } } }))._tag)
        .toBe("MapInvalid")
    }))

  it.effect("an entry with a glob is MapInvalid, saying to list each file (R12)", () =>
    Effect.gen(function*() {
      for (const entry of ["oxlint/plugins/*/index.js", "oxlint/gen?.ts", "oxlint/{a,b}.js"]) {
        const error = yield* invalid({ modules: { oxlint: { path: "oxlint", mayUse: [], entries: [entry] } } })
        expect(error.problems).toEqual([
          "modules.oxlint.entries[0]: An entry is one file relative to the project root, inside the module's folder, written like oxlint/preset.js: no globs (*, ?, {}), no ./ or ../, and no leading or trailing /. List each file on its own."
        ])
      }
    }))

  it("missingEntries names each entry that isn't a file git sees, and nothing when all are (R12)", () => {
    const map: StandardMap = {
      modules: {
        oxlint: { path: "oxlint", mayUse: [], entries: ["oxlint/preset.js", "oxlint/gone.js"] },
        scripts: { path: "scripts", mayUse: [], entries: ["scripts/plugins"] }
      }
    }
    expect(missingEntries(map, ["oxlint/preset.js", "scripts/plugins/a.js"])).toEqual([
      "modules.oxlint.entries has oxlint/gone.js, which is not a file in the project. An entry names one file that exists; fix the path or remove the entry.",
      "modules.scripts.entries has scripts/plugins, which is not a file in the project. An entry names one file that exists; fix the path or remove the entry."
    ])
    expect(missingEntries(map, ["oxlint/preset.js", "oxlint/gone.js", "scripts/plugins"])).toEqual([])
  })
})

describe("decode's problems with vendored folders", () => {
  it.effect("a vendored folder outside its module, or on a file module, is MapInvalid", () =>
    Effect.gen(function*() {
      expect(yield* problems({ modules: { oxlint: { path: "oxlint", mayUse: [], vendored: ["src/x"] } } })).toEqual([
        "modules.oxlint.vendored has src/x, which is not a folder inside oxlint/. A vendored folder lies in its own " +
        "module's folder: list it under the module that owns it."
      ])
      expect(yield* problems({ modules: { main: { path: "src/main.ts", mayUse: [], vendored: ["src/main.ts/x"] } } }))
        .toEqual([
          "modules.main.vendored has src/main.ts/x, which is not a folder inside src/main.ts/. A vendored folder lies in " +
          "its own module's folder: list it under the module that owns it."
        ])
    }))

  it("missingEntries names a vendored folder that holds no file, since it would exempt whatever lands there later", () => {
    const map: StandardMap = { modules: { oxlint: { path: "oxlint", mayUse: [], vendored: ["oxlint/upstream"] } } }
    expect(missingEntries(map, ["oxlint/preset.js"])).toEqual([
      "modules.oxlint.vendored has oxlint/upstream, which holds no file in the project. Fix the path or remove it."
    ])
    expect(missingEntries(map, ["oxlint/upstream/a.js"])).toEqual([])
  })
})

describe("decode's messages", () => {
  it.effect("say where the problem is and how to fix it, in standard.json's terms", () =>
    Effect.gen(function*() {
      expect(yield* problems({ modules: { billing: { path: "src/billing/", mayUse: [] } } })).toEqual([
        "modules.billing.path: A module path is a folder (or one source file) relative to the project root, written " +
        "like src/billing: no globs, no ./ or ../, and no leading or trailing /. Fix the path."
      ])
      expect((yield* problems({ modules: { "billing~test": { path: "src/billing", mayUse: [] } } }))[0]).toMatch(
        /^"billing~test" is not a valid module name\. .*Rename the module\.$/u
      )
      expect(yield* problems({ modules: { billing: { path: "src/billing" } } })).toEqual([
        'modules.billing.mayUse is missing. Every module needs path and mayUse ("mayUse": [] when it uses nothing).'
      ])
      expect((yield* problems({ modules: { billing: { path: "src/billing", mayUse: [], uses: [] } } }))[0]).toMatch(
        /^modules\.billing\.uses is not a field standard\.json knows\./u
      )
      expect((yield* invalidText("{")).problems).toEqual(["standard.json is not valid JSON. Fix its syntax."])
    }))

  it.effect("list every mistake in one run, each with its fix", () =>
    Effect.gen(function*() {
      expect(
        yield* problems({
          modules: {
            billing: { path: "src/billing/", mayUse: ["platform", 3], uses: [] },
            "a~b": { path: "src/a", mayUse: [] },
            ledger: { mayUse: [] }
          },
          extra: true
        })
      ).toEqual([
        "extra is not a field standard.json knows. standard.json has modules and (optionally) $schema; a module has " +
        "path, mayUse and (optionally) entries and vendored: remove the field or fix its spelling.",
        `"a~b" is not a valid module name. A module name starts with a letter or digit and uses only letters, digits, ` +
        "'.', '_', '-' and '/' ('~' is reserved for generated test zones). Rename the module.",
        "modules.billing.uses is not a field standard.json knows. standard.json has modules and (optionally) $schema; " +
        "a module has path, mayUse and (optionally) entries and vendored: remove the field or fix its spelling.",
        "modules.billing.path: A module path is a folder (or one source file) relative to the project root, written " +
        "like src/billing: no globs, no ./ or ../, and no leading or trailing /. Fix the path.",
        "modules.billing.mayUse[1] has the wrong type (expected string). mayUse is an array of module names, e.g. " +
        `["platform"] ([] when the module uses nothing).`,
        'modules.ledger.path is missing. Every module needs path and mayUse ("mayUse": [] when it uses nothing).'
      ])
    }))

  it.effect("say what a wrong type or a missing modules should be", () =>
    Effect.gen(function*() {
      expect(yield* problems({ modules: [] })).toEqual([
        `modules has the wrong type (expected object). modules is an object whose keys are module names, e.g. ` +
        `{"billing": {"path": "src/billing", "mayUse": []}}.`
      ])
      expect(yield* problems({})).toEqual([
        `modules is missing. modules is an object whose keys are module names, e.g. ` +
        `{"billing": {"path": "src/billing", "mayUse": []}}.`
      ])
      expect(yield* problems({ modules: { billing: "src/billing" } })).toEqual([
        `modules.billing has the wrong type (expected object). A module is an object with path and mayUse, e.g. ` +
        `{"path": "src/billing", "mayUse": ["platform"]}.`
      ])
    }))
})
