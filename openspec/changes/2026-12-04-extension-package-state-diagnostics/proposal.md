# Proposal

## Why

Extension discovery reported five different facts with one message. A profile that named a package which
declares and ships an extension, one that declares nothing, one whose declared file is missing, one that is
configured but never installed, and one that nothing configures all produced:

```
unknown extension: "X" — no installed package, extension file, or path matches it. Install the extension or correct the reference; not loaded
```

That sentence is false for four of the five. An installed package is an installed package whether or not it
ships an extension, and the remedy differs per case: fix the manifest, restore the file, install the package,
or correct the reference. The reader is told "I could not find it" about a package sitting on disk.

The `empty-package` code that was supposed to carry the first case was unreachable. Pi's resolver surfaces a
package only through a resource it produced, and discovery only kept packages with `known` entries, so a package
with no resolvable extension never entered the model at all; every package that did enter it had
`filteredOut === true` by construction. Measured on a fixture agent dir: an installed package with no
`pi.extensions` field, one whose `pi.extensions` glob matches nothing, and one whose declared `./index.ts` was
deleted all produced `unknown-reference`, never `empty-package`.

## What Changes

- Discovery carries every configured user-scope source, not only those Pi produced a resource for, and each
  carries two new facts: `installed` and `declaredPatterns`. A source with no install keeps no root and no
  entries.
- `empty-package` becomes reachable and states the evidence: the package is installed at its root, and either it
  declares no `pi.extensions` entries or none of the entries it declares exist.
- `not-installed` is added for a source that settings configure but no install backs.
- `unknown-reference` is narrowed to a reference nothing configures and nothing supplies.
- An exclusion-only reference (`!pattern`) no longer reports `empty-package` for packages that ship nothing:
  a complement selection loses nothing by their being empty. It still reports `filtered-by-settings`, because
  there a shipped entry was removed and behaviour the profile meant to keep is missing.

Selection is unchanged: the same entries are selected for every reference as before, and no diagnostic becomes
fatal.

## Non-goals

- No change to selection semantics of `!`-prefixed references. The live global profiles depend on the current
  complement reading, and `openspec/changes/2026-12-03-negated-glob-grammar-compat` owns that migration.
- No change to exit behaviour. Extension reference failures stay non-fatal by
  `openspec/specs/resource-reference/spec.md` and `openspec/specs/launcher/spec.md`.
- No attempt to express a deliberate switch-off through a generated instance's derived `[]`; that remains the
  recorded trade-off of `8852a1a4e`.
- No install, no network access, no extension execution: discovery stays read-only, and a missing source stays
  reported rather than installed.

## Impact

- `src/extension-discovery.ts`: `DiscoveredPackage` gains `installed` and `declaredPatterns`, `root` becomes
  optional, `emptyPackageDiagnostic` classifies four states, and configured sources are carried from
  `PackageManager.listConfiguredPackages()`.
- Consumers: `src/settings-generator.ts` already guards `root !== undefined`, so an entryless source contributes
  no package root and no rewrite.
- `test/extension-discovery.test.ts` and `test/profile-resolver.test.ts` expectations gain the two new fields.

## Doc Impact

- `docs/prd.md`: none — no product positioning or non-goal changes.
- `docs/architecture/overview.md`: none — module boundaries and the activation flow are unchanged.
- `CONTEXT.md`: none — no new terminology; the codes are diagnostic values, not glossary terms.
- `docs/adr/`: none — no hard-to-reverse decision. The alternative (keep one code and vary the message) was
  rejected because a code is what a reader filters on.
