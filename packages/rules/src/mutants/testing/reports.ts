/**
 * fallow 3.52.0's reports of real runs (design v4, proof B), cut down to the fields mutants reads and a few more. ONE:
 * one vitest project, on a fixture made to give killed, survived, timeout, no_coverage, pruned and runtime_error (an
 * it.skipIf on the mutated value). TWO: two vitest projects that both run a file with two tests of one name, which shows
 * the "<project>::" prefix of a killer's id and the " (2)" suffix of a repeated name.
 */

export const ONE = {
  "kind": "mutation",
  "schema_version": "2",
  "version": "3.52.0",
  "completion": {"status": "partial", "reasons": ["runtime-error"]},
  "summary": {"counts": {"total": 19, "killed": 6, "timeout": 1, "survived": 6, "no_coverage": 2, "runtime_error": 2, "flaky": 0, "pruned": 2, "pending": 0, "equivalent": 0, "compile_error": 0, "not_killed_by_target": 0}},
  "mutants": [
    {"mutant_id": "d1844a7bf7a80622", "file": "src/slow.ts", "line": 3, "column": 10, "operator": "relational-operator", "change": {"from": "<expression>", "to": "false"}, "status": "killed", "killed_by": "src/slow.test.ts::counts", "duration_ms": 13, "covering_tests": ["src/slow.test.ts::counts"]},
    {"mutant_id": "525315064e523580", "file": "src/slow.ts", "line": 3, "column": 12, "operator": "relational-operator", "change": {"from": "<", "to": "!="}, "status": "survived", "duration_ms": 6, "covering_tests": ["src/slow.test.ts::counts"]},
    {"mutant_id": "631e60501417ec5f", "file": "src/slow.ts", "line": 3, "column": 12, "operator": "relational-operator", "change": {"from": "<", "to": "<="}, "status": "killed", "killed_by": "src/slow.test.ts::counts", "duration_ms": 9, "covering_tests": ["src/slow.test.ts::counts"]},
    {"mutant_id": "f23a447905a773f6", "file": "src/slow.ts", "line": 4, "column": 11, "operator": "arithmetic-operator", "change": {"from": "+", "to": "-"}, "status": "timeout", "duration_ms": 515, "covering_tests": ["src/slow.test.ts::counts"]},
    {"mutant_id": "de43b2daf48ff132", "file": "src/slow.ts", "line": 6, "column": 10, "operator": "return-value", "change": {"from": "<expression>", "to": "undefined"}, "status": "killed", "killed_by": "src/slow.test.ts::counts", "duration_ms": 7, "covering_tests": ["src/slow.test.ts::counts"]},
    {"mutant_id": "83b36ea554c3d73c", "file": "src/skip.ts", "line": 1, "column": 39, "operator": "return-value", "change": {"from": "<expression>", "to": "undefined"}, "status": "runtime_error", "covering_tests": ["src/skip.test.ts::runs when enabled"]},
    {"mutant_id": "9121b37cc9a46784", "file": "src/skip.ts", "line": 1, "column": 39, "operator": "relational-operator", "change": {"from": "<expression>", "to": "false"}, "status": "runtime_error", "covering_tests": ["src/skip.test.ts::runs when enabled"]},
    {"mutant_id": "49981d1083d1f5ac", "file": "src/skip.ts", "line": 1, "column": 41, "operator": "relational-operator", "change": {"from": ">", "to": "!="}, "status": "survived", "duration_ms": 169, "covering_tests": ["src/skip.test.ts::runs when enabled"]},
    {"mutant_id": "ac9b4bb42c8f9af6", "file": "src/skip.ts", "line": 1, "column": 41, "operator": "relational-operator", "change": {"from": ">", "to": ">="}, "status": "survived", "duration_ms": 161, "covering_tests": ["src/skip.test.ts::runs when enabled"]},
    {"mutant_id": "e0d8d57b25c58669", "file": "src/strong.ts", "line": 1, "column": 46, "operator": "return-value", "change": {"from": "<expression>", "to": "undefined"}, "status": "killed", "killed_by": "src/strong.test.ts::add > adds", "duration_ms": 121, "covering_tests": ["src/strong.test.ts::add > adds"]},
    {"mutant_id": "007e19c7c63f27f6", "file": "src/strong.ts", "line": 1, "column": 48, "operator": "arithmetic-operator", "change": {"from": "+", "to": "-"}, "status": "killed", "killed_by": "src/strong.test.ts::add > adds", "duration_ms": 134, "covering_tests": ["src/strong.test.ts::add > adds"]},
    {"mutant_id": "88257b0bac808f1d", "file": "src/strong.ts", "line": 3, "column": 38, "operator": "return-value", "change": {"from": "<expression>", "to": "undefined"}, "status": "no_coverage"},
    {"mutant_id": "a79139cdfb91ddab", "file": "src/strong.ts", "line": 3, "column": 40, "operator": "arithmetic-operator", "change": {"from": "*", "to": "/"}, "status": "no_coverage"},
    {"mutant_id": "0b7ff6f020942733", "file": "src/weak.ts", "line": 1, "column": 35, "operator": "relational-operator", "change": {"from": "<expression>", "to": "false"}, "status": "survived", "duration_ms": 6, "covering_tests": ["src/weak.test.ts::is a boolean"]},
    {"mutant_id": "d5afb3808356756e", "file": "src/weak.ts", "line": 1, "column": 35, "operator": "return-value", "change": {"from": "<expression>", "to": "undefined"}, "status": "killed", "killed_by": "src/weak.test.ts::is a boolean", "duration_ms": 13, "covering_tests": ["src/weak.test.ts::is a boolean"]},
    {"mutant_id": "279540c6b2a6275e", "file": "src/weak.ts", "line": 1, "column": 37, "operator": "relational-operator", "change": {"from": ">", "to": ">="}, "status": "survived", "duration_ms": 8, "covering_tests": ["src/weak.test.ts::is a boolean"]},
    {"mutant_id": "337993ec69456276", "file": "src/weak.ts", "line": 1, "column": 37, "operator": "relational-operator", "change": {"from": ">", "to": "!="}, "status": "survived", "duration_ms": 9, "covering_tests": ["src/weak.test.ts::is a boolean"]},
    {"mutant_id": "5b0c296b39d11ba7", "file": "src/orphan.ts", "line": 1, "column": 38, "operator": "return-value", "change": {"from": "<expression>", "to": "undefined"}, "status": "pruned", "prune_reason": "dead-code"},
    {"mutant_id": "9053953798a5e1ed", "file": "src/orphan.ts", "line": 1, "column": 40, "operator": "arithmetic-operator", "change": {"from": "-", "to": "+"}, "status": "pruned", "prune_reason": "dead-code"}
  ],
  "baseline_failures": [],
  "skipped_files": [],
  "worktree": {"checked": true, "allow_dirty": false, "changed_paths": []},
  "errors": [{"code": "runtime-error", "message": "the companion reported a runtime error", "mutant_id": "83b36ea554c3d73c"}, {"code": "runtime-error", "message": "the companion reported a runtime error", "mutant_id": "9121b37cc9a46784"}]
}

export const TWO = {
  "kind": "mutation",
  "schema_version": "2",
  "version": "3.52.0",
  "completion": {"status": "complete", "reasons": []},
  "summary": {"counts": {"total": 2, "killed": 2, "timeout": 0, "survived": 0, "no_coverage": 0, "runtime_error": 0, "flaky": 0, "pruned": 0, "pending": 0, "equivalent": 0, "compile_error": 0, "not_killed_by_target": 0}},
  "mutants": [
    {"mutant_id": "b35914760cbf65e5", "file": "src/twice.ts", "line": 1, "column": 37, "operator": "return-value", "change": {"from": "<expression>", "to": "undefined"}, "status": "killed", "killed_by": "one::src/twice.test.ts::doubles", "duration_ms": 105, "covering_tests": ["one::src/twice.test.ts::doubles", "one::src/twice.test.ts::doubles (2)", "two::src/twice.test.ts::doubles", "two::src/twice.test.ts::doubles (2)"]},
    {"mutant_id": "7f8d912a6a362435", "file": "src/twice.ts", "line": 1, "column": 39, "operator": "arithmetic-operator", "change": {"from": "*", "to": "/"}, "status": "killed", "killed_by": "one::src/twice.test.ts::doubles (2)", "duration_ms": 131, "covering_tests": ["one::src/twice.test.ts::doubles", "one::src/twice.test.ts::doubles (2)", "two::src/twice.test.ts::doubles", "two::src/twice.test.ts::doubles (2)"]}
  ],
  "baseline_failures": [],
  "skipped_files": [],
  "worktree": {"checked": true, "allow_dirty": false, "changed_paths": []},
  "errors": [{"code": "duplicate-test-ids", "message": "4 dry-run test ids belong to tests with the same title: one::src/twice.test.ts::doubles, one::src/twice.test.ts::doubles (2), two::src/twice.test.ts::doubles, two::src/twice.test.ts::doubles (2); the runner numbers them in report order, so their kill evidence is not reliable (for example `test.each` without unique titles); give each test a unique title"}]
}
