# Test plan

Every command below runs in src/pi-extensions/pi-profile-switch. A run that matches zero tests prints the same
summary as a passing run, so each Stage case also asserts its named case appears in --reporter=verbose output; a
missing name is a failure even when the summary is green.

## 0. Baseline measured 2026-12-03

- Dependencies were installed with npm ci --ignore-scripts (postinstall is not run; the package is not installed
  into any live Pi).
- npm test (vitest run): 57 files, 1016 tests, 2 failed. Neither failure touches this change and neither is in a
  file this plan edits:
  - test/launcher.integration.test.ts "rpc mode writes the startup notice to stderr only": expected the shared
    history to contain upgrade:99.0.0. It passes when the file is run in isolation, so it is order-dependent.
  - test/sparse-resource-selection.integration.test.ts "absolute and ~ native skill overrides stay effective for
    an omitted kind": expected native ~ overrides to hide hidden-skill. It also fails in isolation (1 failed, 42
    passed of 43 across the two rerun files), so it is pre-existing and environment-dependent: the test spawns a
    real pi against the real home state.
- npm run check (tsc --noEmit): result recorded in the change's commit message / report; it must be zero errors
  before any Stage 1 work starts.

The baseline is therefore "2 known failures, named above". Do not report the suite as green; report the count and
the two names.

## 1. Characterization cases (Stage 1; must pass before and after the module move)

File: test/profile-resolver.test.ts, new describe "reference grammar characterization".

- C1. A global-source profile with extensions: ["!**/*pi-core-tps-stats*"] over the three-extension fixture
  selects alpha.ts and beta.ts, omits pi-core-tps-stats.ts, and emits no diagnostics. This is the measured probe
  in design.md section 1.2 and matrices.md section 2.
- C2. The same fixture with extensions: ["**"] selects all three.
- C3. The same fixture with extensions: ["!alpha"] selects none and reports an unknown-reference diagnostic with
  reference "!alpha".
- C4. A unit test on the grammar module (or, before the module exists, on minimatch directly) pins the parity
  reading: !internal-* matches alpha and not internal-a; !!internal-* matches internal-a and not alpha.
- C5. test/profile-composition.test.ts keeps the three existing guard tests: project-append rejection for all
  four kinds, the standalone branch, and the untouched global/bare/bracket cases.

Command:

    npx vitest run test/profile-resolver.test.ts test/profile-composition.test.ts --reporter=verbose | tee /tmp/c0l13-c*.log

Assertion that the cases ran: /tmp/c0l13-c*.log contains "C1", "C2", "C3", "C4" and the three guard test names.
Failure path: a missing name means the case did not run; a changed selection set means the move changed behavior.

Live-equivalence companion (read-only): resolve a copy of each live profile shape against the fixture discovery
and diff the selected extension paths before and after the commit. Expected: empty diff. Never write under
/home/bitnom/.pi-profile-switch.

## 2. Stage 1 failing-first cases (fail before the diagnostic exists)

File: test/profile-resolver.test.ts, new describe "negated reference diagnostic".

- N1. For each of skills, extensions, mcps, tools: a global-source profile with a negated glob (for example
  "!internal-*") produces exactly one diagnostic { kind, code: "negated-reference", reference } whose message
  contains the reference and the words "everything except". Fixture universes per kind; selection must equal the
  C1/C4 result (no behavior change).
- N2. A project-source profile with promptStrategy omitted or "replace" produces the same diagnostic.
- N3. A project append half produces the existing CatalogError and no diagnostic (the guard wins).
- N4. No diagnostic for a plain glob, nor for a native settings "!" entry carried by the generator
  (test/settings-generator-selection.test.ts already covers the passthrough; add the no-diagnostic assertion to
  the resolver cases).

Command:

    npx vitest run test/profile-resolver.test.ts test/settings-generator-selection.test.ts --reporter=verbose | tee /tmp/c0l13-n*.log

Failing-first proof: before N1 is implemented the run must fail on the missing diagnostic; record that output in
the Stage 1 commit message. After implementation it must pass and the named cases must appear in the log.

## 3. Stage 2 failing-first cases (only after approval A2 and the ADR)

File: test/profile-resolver.test.ts and test/reference-grammar.test.ts (new).

- E1. extensions: ["**", "!**/*tps*"] selects every fixture extension except the match.
- E2. ["!**/*tps*", "**"] selects the same set as E1 (order-insensitive).
- E3. extensions: ["!**/*tps*"] (only exclusions) fails with ReferenceGrammarError code negation-only, naming the
  profile, kind, list and the fix (add "**" or explicit names).
- E4. "!!internal-*" fails with ReferenceGrammarError code ambiguous-negation (no parity toggling).
- E5. "\!name" selects an identity literally named "!name".
- E6. The guard is unchanged for a composed append project half (CatalogError, narrowing message) and allowed for
  a standalone append exclusion.
- E7. Live-profile equivalence: a fixture profile with extensions: ["**", "!**/*pi-core-tps-stats*"] resolves to
  the same extension path set as the measured current single-entry form; both live profile shapes are copied into
  fixtures, never edited in place.
- E8. test/settings-generator-selection.test.ts keeps passing: native "!" entries are carried verbatim.

Command:

    npx vitest run test/reference-grammar.test.ts test/profile-resolver.test.ts test/profile-composition.test.ts test/settings-generator-selection.test.ts --reporter=verbose | tee /tmp/c0l13-e*.log
    npm run check

Failing-first proof: E1-E5 fail against the current grammar (E1 selects everything when the complement is used
with "**", E3 resolves to nothing, E4 is a silent parity match). Record the pre-implementation output.

## 4. Operator-only migration check (Stage 2 release window)

1. Copy leader.json and worker.json to a temporary profiles directory (PI_PROFILE_SWITCH_DIR), never editing the
   live files.
2. Resolve each copy against a fixed fixture extension discovery and capture the selected entry paths.
3. In the same temporary copies, change extensions to ["**", "!**/*pi-core-tps-stats*"] and resolve again with the
   Stage 2 code.
4. Diff the two path lists. Expected: empty. Any difference blocks the live edit.
5. Rollback if needed: the live directory already holds .bak-* copies; restoring the previous file is the
   operator's rollback. A lane does not perform steps 3-5.

## 5. Stage gates

| Stage | Gate before tests run | Tests | Exit criterion |
| --- | --- | --- | --- |
| Stage 0 (this plan) | bead | none written | this document reviewed; no source/test diff |
| Stage 1 | approval A1 | C1-C5 (green before), N1-N4 (red before) | all named cases pass; selection sets unchanged; full suite still shows only the two named pre-existing failures |
| Stage 2 | approval A2 + ADR | E1-E8 (red before) | all pass; live equivalence diff empty; npm run check zero errors |
| Stage 3 | A2 landed | characterization rows updated | duplicates gone; no missing case names |
