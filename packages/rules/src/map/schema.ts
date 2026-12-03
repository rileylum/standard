import { Schema } from "effect"

/**
 * standard.json's shape: each module names its folder (or, for an entry such as src/main.ts, its one file) and the
 * modules it may use. The rest of the map module reads maps decoded with it.
 */

export const MODULE_NAME_RULE = "A module name starts with a letter or digit and uses only letters, digits, '.', '_', '-' " +
  "and '/' ('~' is reserved for generated test zones). Rename the module."

const ModuleName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u, {
  message: MODULE_NAME_RULE
})).annotate({
  description: "A module name: letters, digits, '.', '_', '-' and '/'. '~' is reserved for generated test zones."
})

const ModulePath = Schema.String.check(Schema.isPattern(/^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/u, {
  message: "A module path is a folder (or one source file) relative to the project root, written like src/billing: " +
    "no globs, no ./ or ../, and no leading or trailing /. Fix the path."
}))
  .annotate({
    description: "The module's folder (or entry file) relative to the project root, e.g. src/billing; no globs, no ./ or ../."
  })

// R12: an entry is one concrete file, so it can't quietly widen to files nobody reviewed.
const EntryFile = Schema.String.check(Schema.isPattern(/^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/u, {
  message: "An entry is one file relative to the project root, inside the module's folder, written like " +
    "oxlint/preset.js: no globs (*, ?, {}), no ./ or ../, and no leading or trailing /. List each file on its own."
}))
  .annotate({
    description: "One file a tool loads by path, relative to the project root and inside the module's folder, e.g. oxlint/preset.js; no globs."
  })

const VendoredFolder = Schema.String.check(Schema.isPattern(/^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/u, {
  message: "A vendored folder is relative to the project root, inside the module's folder, written like " +
    "oxlint/plugins/anti-slop: no globs, no ./ or ../, and no leading or trailing /. Fix the path."
}))
  .annotate({
    description: "A folder of upstream code inside the module's folder, relative to the project root, e.g. oxlint/plugins/anti-slop."
  })

const Module = Schema.Struct({
  path: ModulePath,
  mayUse: Schema.Array(ModuleName).annotate({ description: "The modules this module may import." }),
  vendored: Schema.optionalKey(
    Schema.Array(VendoredFolder).annotate({
      description:
        "Folders inside the module that hold code copied from upstream as it is (docs/adr/vendored-code.md). TypeScript may leave them out (standard:untyped-file skips them); every other rule still applies. Marking a folder vendored narrows the check, so it is a reviewed change."
    })
  ),
  entries: Schema.optionalKey(
    Schema.Array(EntryFile).annotate({
      description:
        "Files a tool loads by path, so no import reaches them (plugins, scripts, a config): fallow treats them as entry points. Each is one file that exists, not a glob. They are not public: other modules still reach the module only through its index.ts. Adding an entry widens the map."
    })
  )
})
export type Module = typeof Module.Type

export const StandardMap = Schema.Struct({
  $schema: Schema.optionalKey(Schema.String),
  modules: Schema.Record(ModuleName, Module)
}).annotate({ title: "standard.json", description: "The context map: every module and what it may depend on." })
export type StandardMap = typeof StandardMap.Type

/** A module whose path is a source file (an entry point), not a folder. */
export const isFileModule = (module: Module): boolean => /\.[cm]?[jt]sx?$/.test(module.path)

export const sortedNames = (map: StandardMap): ReadonlyArray<string> => Object.keys(map.modules).sort()

export const inside = (child: string, parent: string): boolean => child.startsWith(`${parent}/`)
