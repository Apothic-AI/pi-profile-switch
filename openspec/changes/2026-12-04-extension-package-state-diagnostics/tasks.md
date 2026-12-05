# Tasks

## 1. Carry the states discovery could not see

- [x] 1.1 Carry every configured user-scope source onto the model, and give each package `installed` and
  `declaredPatterns`; make `root` optional for a source with no install. Files:
  `src/extension-discovery.ts`. Verification: `npx vitest run test/extension-discovery.test.ts` — the cases
  "carries skills-only and not-installed packages as states, without advertising entries", "carries a package
  whose declared entry is missing on disk as an empty package", and "does not advertise a local source that
  resolves to a bare directory as an entry" fail against the pre-change source (they assert `packages` entries
  that the old code omitted) and pass after it.

- [x] 1.2 Report one code per fact: `empty-package` for an installed package with nothing resolvable (quoting the
  declared patterns), `not-installed` for a configured source with no install, `unknown-reference` for a
  reference nothing configures, `filtered-by-settings` unchanged, and silence for an authored `[]`. Files:
  `src/extension-discovery.ts`. Verification: `npx vitest run test/extension-discovery.test.ts` — the five cases in
  "package state diagnostics: one fact, one code (swarm-iq2)" assert each code and the evidence in its message;
  the control case asserts the three reachable codes are pairwise distinct and that no unresolved case carries
  the empty-package wording.

- [x] 1.3 Stop an exclusion-only reference from reporting `empty-package` for a package that ships nothing, while
  keeping `filtered-by-settings` for an entry a filter removed. Files: `src/extension-discovery.ts`.
  Verification: `npx vitest run test/extension-discovery.test.ts` — "an exclusion-only glob reports a
  filtered-out entry but not a package that ships nothing" asserts the negated reference emits exactly one
  diagnostic and that the positive glob still emits both, so the narrowing cannot become blanket silence.

## 2. Keep the consumers green

- [x] 2.1 Update the package-shape assertions in `test/extension-discovery.test.ts` and the constructed
  `DiscoveredPackage` in `test/profile-resolver.test.ts` for the two new fields, and confirm no other module
  needed a change. Files: `test/extension-discovery.test.ts`, `test/profile-resolver.test.ts`.
  Verification: `npx vitest run` — 1030 passed, 2 failed; both failures
  (`test/resource-selection-docs.test.ts` internal link to the absent `docs/adr/0020-…`, and
  `test/openspec-change-tasks.test.ts` unticked task 4.1 in `2026-12-03-negated-glob-grammar-compat`) reproduce
  identically with this change stashed, so they are pre-existing and unrelated. `npx tsc --noEmit` reports only
  the pre-existing missing `@earendil-works/pi-ai/compat` fixture dependency.

## 3. Record

- [x] 3.1 Record the decision and the rejected alternatives. Files: `DECISIONS.md`, this change directory.
  Verification: this file's task list is fully ticked (the change is implemented, not planned), and
  `npx vitest run test/openspec-change-tasks.test.ts` reports only the pre-existing violation named in 2.1.
