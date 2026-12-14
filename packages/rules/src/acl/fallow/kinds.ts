/**
 * fallow 3.52.0 issue kinds under `check` in its JSON output: result key → issue id and description (from
 * issue-registry.json). The keys are fallow's own strings, so they are quoted.
 */
export const CHECK_KINDS = {
  "unused_files": { id: "unused-file", description: "File is not reachable from any entry point" },
  "unused_exports": { id: "unused-export", description: "Export is never imported" },
  "unused_types": { id: "unused-type", description: "Type export is never imported" },
  "private_type_leaks": { id: "private-type-leak", description: "Exported signature references a private type" },
  "deprecated_exports_in_use": { id: "deprecated-export-in-use", description: "Export marked @deprecated is still referenced" },
  "unused_dependencies": { id: "unused-dependency", description: "Dependency listed but never imported" },
  "unused_dev_dependencies": { id: "unused-dev-dependency", description: "Dev dependency listed but never imported" },
  "unused_optional_dependencies": { id: "unused-optional-dependency", description: "Optional dependency listed but never imported" },
  "unused_enum_members": { id: "unused-enum-member", description: "Enum member is never referenced" },
  "unused_class_members": { id: "unused-class-member", description: "Class member is never referenced" },
  "unused_protected_class_members": { id: "unused-protected-class-member", description: "Protected class member is never referenced" },
  "namespace_escapes": { id: "namespace-escape", description: "Namespace binding is used as a whole value, so its exports are not checked" },
  "test_only_exports": { id: "test-only-export", description: "Export is used only by test-side files" },
  "unused_namespace_members": { id: "unused-namespace-member", description: "Namespace member is never referenced" },
  "unused_store_members": { id: "unused-store-member", description: "Store member is never accessed by any consumer" },
  "unresolved_imports": { id: "unresolved-import", description: "Import could not be resolved" },
  "unlisted_dependencies": { id: "unlisted-dependency", description: "Dependency used but not in package.json" },
  "unlisted_binaries": { id: "unlisted-binary", description: "Binary used but provided by no installed package" },
  "duplicate_exports": { id: "duplicate-export", description: "Export name appears in multiple modules" },
  "duplicate_export_aliases": { id: "duplicate-export-alias", description: "One module exports one binding under two or more names" },
  "type_only_dependencies": { id: "type-only-dependency", description: "Production dependency only used via type-only imports" },
  "test_only_dependencies": { id: "test-only-dependency", description: "Production dependency only imported by test files" },
  "dev_dependencies_in_production": { id: "dev-dependency-in-production", description: "devDependency imported by production code with a runtime import" },
  "circular_dependencies": { id: "circular-dependency", description: "Circular dependency chain detected" },
  "re_export_cycles": { id: "re-export-cycle", description: "Two or more barrel files re-export from each other in a loop" },
  "package_cycles": { id: "package-cycle", description: "Two or more workspace packages import each other in a loop" },
  "boundary_call_violations": { id: "boundary-call-violation", description: "Zoned file calls a callee its zone forbids" },
  "policy_violations": { id: "policy-violation", description: "Usage violates a configured rule-pack policy" },
  "invalid_client_exports": { id: "invalid-client-export", description: "\"use client\" file exports a server-only / route-config name" },
  "mixed_client_server_barrels": { id: "mixed-client-server-barrel", description: "Barrel re-exports both a \"use client\" module and a server-only module" },
  "misplaced_directives": { id: "misplaced-directive", description: "\"use client\" / \"use server\" directive is not in the leading position and is ignored" },
  "unprovided_injects": { id: "unprovided-inject", description: "inject() / getContext() reads a key that no provide() / setContext() supplies" },
  "unrendered_components": { id: "unrendered-component", description: "A component is reachable through a barrel but rendered nowhere" },
  "unused_component_props": { id: "unused-component-prop", description: "A Vue, Svelte, or React component prop is referenced nowhere in its own component" },
  "absent_component_props": { id: "absent-component-prop", description: "Known reachable callers omit an optional prop consumed inside its component" },
  "constant_parameters": { id: "constant-parameter", description: "Each visible call passes a function parameter in the same way" },
  "unused_component_emits": { id: "unused-component-emit", description: "A Vue <script setup> defineEmits event is emitted nowhere in its own component" },
  "unused_component_inputs": { id: "unused-component-input", description: "An Angular @Input() / signal input() / model() input is read nowhere in its own component" },
  "unused_component_outputs": { id: "unused-component-output", description: "An Angular @Output() / signal output() output is emitted nowhere in its own component" },
  "unused_svelte_events": { id: "unused-svelte-event", description: "A Svelte component dispatches a createEventDispatcher event whose name is listened to nowhere in the project" },
  "unused_server_actions": { id: "unused-server-action", description: "A Next.js Server Action exported from a \"use server\" file is referenced by no code in the project" },
  "unused_load_data_keys": { id: "unused-load-data-key", description: "A SvelteKit load() or React Router / Remix loader return-object key is read by no consumer" },
  "unused_effect_layers": { id: "unused-effect-layer", description: "An Effect layer is composed only into layers that nothing uses" },
  "unused_tagged_errors": { id: "unused-tagged-error", description: "An Effect tagged error class is referenced only as a type or a catchTag string, and no code constructs or fails with it" },
  "unproduced_catch_tags": { id: "unproduced-catch-tag", description: "A catchTag handler names a project error tag that no code produces" },
  "route_collisions": { id: "route-collision", description: "Two or more Next.js App Router route files resolve to the same URL" },
  "dynamic_segment_name_conflicts": { id: "dynamic-segment-name-conflict", description: "Sibling Next.js dynamic route segments use different slug names at the same position" },
  "stale_suppressions": { id: "stale-suppression", description: "Suppression comment or tag no longer matches any issue" },
  "unused_catalog_entries": { id: "unused-catalog-entry", description: "Catalog entry not referenced by any workspace package" },
  "empty_catalog_groups": { id: "empty-catalog-group", description: "Named catalog group has no entries" },
  "unresolved_catalog_references": { id: "unresolved-catalog-reference", description: "package.json references a catalog that does not declare the package" },
  "unused_dependency_overrides": { id: "unused-dependency-override", description: "Package-manager override target is not declared or resolved" },
  "misconfigured_dependency_overrides": { id: "misconfigured-dependency-override", description: "Package-manager override has an unparsable key or value" },
  "prop_drilling_chains": { id: "prop-drilling", description: "A React/Preact prop is forwarded unchanged through 2 or more components to a distant consumer" },
  "thin_wrappers": { id: "thin-wrapper", description: "A React/Preact component whose whole body is a single spread-forwarded child render (a candidate for inlining)" },
  "duplicate_prop_shapes": { id: "duplicate-prop-shape", description: "Three or more React/Preact components across two or more files declare an identical prop-name set (a missing shared Props type)" }
} as const satisfies Record<string, { readonly id: string; readonly description: string }>

export type CheckKey = keyof typeof CHECK_KINDS

/**
 * The complexity and duplication rules check reports from fallow's health and dupes sections. fallow's
 * high-cyclomatic-complexity isn't one: oxlint's complexity is the only cyclomatic limit.
 */
const OTHER_RULES = [
  "high-cognitive-complexity",
  "long-file",
  "code-duplication"
] as const

/**
 * The fallow rules whose doc this package writes by hand, because it configures them or says more than fallow does.
 * Their findings carry the doc's fix, not fallow's action, and fallow/gen-docs.ts leaves their docs alone.
 */
export const HAND_WRITTEN_DOCS: ReadonlySet<string> = new Set([
  "code-duplication",
  "duplicate-export-alias",
  "high-cognitive-complexity",
  "unused-export",
  "unused-file"
])

/** Every rule id the fallow engine can report. */
export const RULE_IDS: ReadonlyArray<string> = [
  "standard:forbidden-dependency",
  "standard:unmapped-file",
  ...Object.values(CHECK_KINDS).map((kind) => `fallow:${kind.id}`),
  ...OTHER_RULES.map((id) => `fallow:${id}`)
]
