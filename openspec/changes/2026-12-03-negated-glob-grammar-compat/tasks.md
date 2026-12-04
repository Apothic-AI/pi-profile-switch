# Tasks

This change is plan only. Stage 0 is this documentation. Stages 1-3 are gated and MUST NOT start from this
change: the bead records plan pending, no implementation, and no blanket parser change or live profile edit is
authorized. Each implementation task names its spec-delta scenarios (once the implementing change defines them),
a command, and a check with a real failure path. Case numbers refer to test-plan.md; tables to matrices.md.

## 1. Stage 0 - this plan (done)

- [x] 1.1 Write openspec/changes/2026-12-03-negated-glob-grammar-compat/: .openspec.yaml (skip_specs: true),
  proposal.md, design.md, matrices.md, test-plan.md, tasks.md. Verification: the six paths exist and
  git status --short shows nothing outside this directory for the change; any source, schema or profile diff is a
  failure of the plan-only scope.

- [x] 1.2 Record the measured evidence rather than asserting it: minimatch 10.2.6 parity table, the three-case
  resolver probe, the jq survey of the three live profiles, and the native-Pi override reading, each with its
  command or source path in design.md section 8 and matrices.md sections 1-3. Verification: re-run the two node
  commands and the jq command as written and compare the printed values to the tables; a mismatch is a failed
  task. Fact to source checklist: design.md section 8 (minimatch version, code line refs, live profile paths,
  native dist paths, FT54 paths, SI continuation path).

- [x] 1.3 Record the approval gates and prohibitions. Verification: design.md section 9 names A1 and A2; the
  proposal Non-goals section names no parser change, no live profile edit, no install/reload/pin; grep for those
  phrases in the two files returns them.

## 2. Stage 1 - compatibility, non-breaking (BLOCKED: approval A1)

Scope: current semantics stay; one grammar module owns the predicates; users get a diagnostic and docs. No
selection set changes.

- [ ] 2.1 Add src/reference-grammar.ts with the current reading (parseReference classifies literal/glob/exclusion;
  matchReference keeps minimatch's default for now) and move the duplicated predicates in
  src/profile-resolver.ts:274-276, src/extension-discovery.ts:231, src/switching/tool-references.ts:81 and
  src/profile-composition.ts:147-150 onto it, one call site per commit. Verification: npm run check; and
  npx vitest run test/profile-resolver.test.ts test/profile-composition.test.ts test/extension-discovery.test.ts
  --reporter=verbose shows cases C1-C5 by name and every existing case passes. Failure path: a remaining inline
  "*" / "?" predicate (grep) or a characterization name absent from the verbose log.

- [ ] 2.2 Add the non-fatal negated-reference diagnostic for a negated glob in a global or project-replace
  definition, with cases N1-N4 in test/profile-resolver.test.ts and the no-diagnostic assertion in
  test/settings-generator-selection.test.ts. Verification: the N1-N4 run is red before the change and green
  after, and the named cases appear in --reporter=verbose output; the selection assertions equal C1/C4.
  Failure path: a diagnostic on the append half, a diagnostic on a native settings "!" entry, or a changed
  selection set. Test file paths this task modifies: test/profile-resolver.test.ts,
  test/settings-generator-selection.test.ts.

- [ ] 2.3 Documentation sync: README.md and README.zh-CN.md (state today's reading: a negated glob selects the
  complement, and the exclusion form is planned), docs/architecture/overview.md (add the grammar module to the
  module table and note the four consumers), and a resource-reference spec delta for the new diagnostic in the
  implementing change directory (not this one). Verification: git diff names exactly those paths; the spec delta
  has a named scenario for the diagnostic; git diff --check is clean. Failure path: a doc claim that the
  exclusion form already ships, or an unlisted path changed.

- [ ] 2.4 Prove compatibility end to end. Verification: npx vitest run (full suite) reports the same two named
  baseline failures and no new ones (test-plan.md section 0), and the read-only live-profile equivalence check in
  test-plan.md section 1 produces an empty diff. Failure path: a new failure, or a non-empty diff.

## 3. Stage 2 - exclusion semantics (BLOCKED: approval A2 and the ADR)

Scope: breaking grammar change plus the live migration in one release window.

- [ ] 3.1 Write docs/adr/0023-reference-negation-grammar.md (next available number at implementation time; 0022 is
  the highest today) with the decision, the rejected alternatives from design.md section 3, the truth table from
  matrices.md section 5, and the rollback condition. Verification: the file exists, its number is unused, and
  design.md section 9 approval A2 is recorded as granted in the implementing change. Failure path: number
  collision or a decision that contradicts the matrices table.

- [ ] 3.2 Implement exclusion semantics: one leading "!" subtracts from the kind selection; matchReference uses
  nonegate: true; negation-only lists raise ReferenceGrammarError code negation-only; "!!" raises
  ambiguous-negation; "\!" selects a literal leading "!"; the guard keeps rejecting a composed append project
  half and allows a standalone append exclusion. Files: src/reference-grammar.ts, src/profile-resolver.ts,
  src/extension-discovery.ts, src/switching/tool-references.ts, src/profile-composition.ts. Verification:
  E1-E8 in test/reference-grammar.test.ts and test/profile-resolver.test.ts are red before and green after,
  npm run check is zero errors, and the named cases appear in --reporter=verbose output. Failure path: a
  complement still selected, a parity form silently accepted, or a kind with its own predicate. Test file paths
  this task modifies: test/reference-grammar.test.ts, test/profile-resolver.test.ts, test/profile-composition.test.ts,
  test/settings-generator-selection.test.ts.

- [ ] 3.3 Spec and doc sync: resource-reference spec delta (grammar forms, guard scope, diagnostics),
  README.md and README.zh-CN.md (exclusion form and migration), docs/architecture/overview.md (single owner),
  CONTEXT.md (define "exclusion reference"). Verification: each path appears in git diff; git diff --check clean;
  no restatement of the ADR reasoning (link instead). Failure path: a missing path or a glossary term used
  without a definition.

- [ ] 3.4 Operator migration of leader.json and worker.json to extensions: ["**", "!**/*pi-core-tps-stats*"] in
  the same release window, executed by the operator, not a lane. Verification: test-plan.md section 4 equivalence
  diff is empty before the live write; rollback is restoring the existing .bak copy; the live write and its
  verification are recorded in the space record. Failure path: a non-empty diff or a migration performed without
  the equivalence record.

## 4. Stage 3 - cleanup (BLOCKED: Stage 2 landed)

- [ ] 4.1 Remove the legacy complement path and the duplicated predicates, keep the escape and the negation-only
  error, update the characterization rows in the named test files to the new truth table, and re-run the full
  suite. Verification: grep finds no local "*" / "?" predicate outside src/reference-grammar.ts; the full suite
  shows only the named baseline failures; npm run check is zero errors. Failure path: a leftover predicate or a
  characterization row asserting the old complement reading.
