import { inside, isFileModule, MODULE_NAME_RULE, sortedNames } from "./schema.ts"
import type { Module, StandardMap } from "./schema.ts"

/**
 * What's wrong with a standard.json, said in its own terms: where (modules.<name>.<field>, as the file nests it), what,
 * and how to fix it. Every problem is reported at once, so one run lists all of a map's mistakes.
 */

const at = (name: string, field?: string): string => `modules.${name}${field === undefined ? "" : `.${field}`}`

const edgeProblems = (name: string, module: Module, declared: ReadonlySet<string>): ReadonlyArray<string> => {
  const problems: Array<string> = []
  const seen = new Set<string>()
  for (const used of module.mayUse) {
    if (used === name) {
      problems.push(`${at(name, "mayUse")} lists ${name} itself. A module may always use its own files; remove it.`)
    } else if (!declared.has(used)) {
      problems.push(
        `${at(name, "mayUse")} names ${used}, which is not a declared module. Fix the name, or declare ${used} under modules.`
      )
    }
    if (seen.has(used)) {
      problems.push(`${at(name, "mayUse")} lists ${used} twice. Remove one.`)
    }
    seen.add(used)
  }
  return problems
}

const placementProblems = (name: string, module: Module, other: string, otherModule: Module): ReadonlyArray<string> => [
  ...(otherModule.path === module.path && name < other
    ? [
      `${at(name, "path")} and ${at(other, "path")} are both ${module.path}. Each module has a folder of its own: ` +
      "change one path, or merge the two modules."
    ]
    : []),
  ...(inside(otherModule.path, module.path)
    ? [
      `${at(other, "path")} (${otherModule.path}) is inside ${at(name, "path")} (${module.path}). Modules don't nest: ` +
      `move ${other} out of ${module.path}, or remove it and let ${name} own its files.`
    ]
    : [])
]

const entryProblems = (name: string, module: Module): ReadonlyArray<string> => {
  if (isFileModule(module)) {
    return (module.entries ?? []).length === 0
      ? []
      : [`${at(name, "entries")} is set, but ${name} is one file (${module.path}), which is already an entry. Remove entries.`]
  }
  return (module.entries ?? []).flatMap((entry) =>
    inside(entry, module.path)
      ? []
      : [
        `${at(name, "entries")} has ${entry}, which is not inside ${module.path}/. An entry is a file in its own ` +
        "module's folder: list it under the module that owns it."
      ]
  )
}

const vendoredProblems = (name: string, module: Module): ReadonlyArray<string> =>
  (module.vendored ?? []).flatMap((folder) =>
    !isFileModule(module) && inside(folder, module.path)
      ? []
      : [
        `${at(name, "vendored")} has ${folder}, which is not a folder inside ${module.path}/. A vendored folder lies in ` +
        "its own module's folder: list it under the module that owns it."
      ]
  )

/** The problems decoding can't see: names that don't resolve, self-edges, nesting and entries outside the module. */
export const mapProblems = (map: StandardMap): ReadonlyArray<string> => {
  const names = sortedNames(map)
  const declared = new Set(names)
  return names.flatMap((name) => {
    const module = map.modules[name]
    if (module === undefined) {
      return []
    }
    const placement = names.flatMap((other) => {
      const otherModule = map.modules[other]
      return other === name || otherModule === undefined ? [] : placementProblems(name, module, other, otherModule)
    })
    return [
      ...edgeProblems(name, module, declared),
      ...placement,
      ...entryProblems(name, module),
      ...vendoredProblems(name, module)
    ]
  })
}

/** What each field holds, said when a value has the wrong type. */
const FIELD_HINTS = new Map<string, string>([
  ["modules", "modules is an object whose keys are module names, e.g. {\"billing\": {\"path\": \"src/billing\", \"mayUse\": []}}."],
  ["module", "A module is an object with path and mayUse, e.g. {\"path\": \"src/billing\", \"mayUse\": [\"platform\"]}."],
  ["path", "path is a string, e.g. \"src/billing\"."],
  ["mayUse", "mayUse is an array of module names, e.g. [\"platform\"] ([] when the module uses nothing)."],
  ["entries", "entries is an array of files, e.g. [\"oxlint/preset.js\"]."],
  ["vendored", "vendored is an array of folders, e.g. [\"oxlint/plugins/anti-slop\"]."],
  ["$schema", "$schema is a string: the path of standard.json's JSON Schema."]
])

const KNOWN_FIELDS = "standard.json has modules and (optionally) $schema; a module has path, mayUse and (optionally) entries and vendored"

/** A Schema issue's path, `["modules"]["billing"]["mayUse"][1]`, as its segments: names, and indexes as written ([1]). */
const segmentsOf = (path: string): ReadonlyArray<string> =>
  [...path.matchAll(/\["((?:[^"\\]|\\.)*)"\]|(\[\d+\])/gu)].map((match) => match[2] ?? match[1] ?? "")

const isIndex = (segment: string): boolean => segment.startsWith("[")

/** The segments as standard.json nests them: modules.billing.mayUse[1]. */
const written = (segments: ReadonlyArray<string>): string =>
  segments.map((segment, index) => isIndex(segment) || index === 0 ? segment : `.${segment}`).join("")

/** The field a value belongs to: the last name, or "module" for a value under modules.<name>. */
const fieldOf = (segments: ReadonlyArray<string>): string => {
  const names = segments.filter((segment) => !isIndex(segment))
  return names.length === 2 && names[0] === "modules" ? "module" : names.at(-1) ?? "modules"
}

/** One Schema issue, said in standard.json's terms: where it is, what's wrong, how to fix it. */
const readable = (what: string, path: string): string => {
  const segments = segmentsOf(path)
  const where = written(segments)
  if (what === "Expected no excess property") {
    return segments.length === 2 && segments[0] === "modules"
      ? `"${segments[1] ?? ""}" is not a valid module name. ${MODULE_NAME_RULE}`
      : `${where} is not a field standard.json knows. ${KNOWN_FIELDS}: remove the field or fix its spelling.`
  }
  if (what === "Missing key") {
    return where === "modules"
      ? `modules is missing. ${FIELD_HINTS.get("modules") ?? ""}`
      : `${where} is missing. Every module needs path and mayUse ("mayUse": [] when it uses nothing).`
  }
  return what.startsWith("Expected ")
    ? `${where} has the wrong type (${what.toLowerCase()}). ${FIELD_HINTS.get(fieldOf(segments)) ?? ""}`.trimEnd()
    : `${where}: ${what}`
}

/** Schema's message, every issue of it, as one problem each. */
export const schemaProblems = (message: string): ReadonlyArray<string> => {
  const issues = [...message.matchAll(/(?<what>[\s\S]*?)\n\s+at (?<path>\[.*\])(?:\n|$)/gu)]
  if (issues.length === 0) {
    return [message === "Expected a valid JSON string" ? "standard.json is not valid JSON. Fix its syntax." : message]
  }
  return issues.map((issue) => readable(issue.groups?.["what"] ?? "", issue.groups?.["path"] ?? ""))
}

/**
 * The entries that name no file in the project (R12), and the vendored folders that hold none, given every file git
 * sees: each is a problem for MapInvalid, since an entry that matches nothing would quietly keep nothing alive.
 */
export const missingEntries = (map: StandardMap, files: ReadonlyArray<string>): ReadonlyArray<string> => {
  const present = new Set(files)
  return sortedNames(map).flatMap((name) => [
    ...(map.modules[name]?.entries ?? []).flatMap((entry) =>
      present.has(entry)
        ? []
        : [
          `${at(name, "entries")} has ${entry}, which is not a file in the project. An entry names one file that exists; ` +
          "fix the path or remove the entry."
        ]
    ),
    // A vendored folder with no file in it would quietly exempt whatever is added there later.
    ...(map.modules[name]?.vendored ?? []).flatMap((folder) =>
      files.some((file) => inside(file, folder))
        ? []
        : [`${at(name, "vendored")} has ${folder}, which holds no file in the project. Fix the path or remove it.`]
    )
  ])
}
