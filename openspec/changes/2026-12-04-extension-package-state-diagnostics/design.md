# Design

## Decisions

### One code per fact, not one message per fault

Rejected: keep `unknown-reference` and vary the message. A diagnostic's value to a reader is the pair
(code, message); the code is what a status display, a log filter, or a test asserts on. Four facts behind one
code made "is this my profile's fault, the package's fault, or neither" unanswerable without reading English,
and the case that started this (`empty-package`) could never fire.

Measured (`test/extension-discovery.test.ts`, "package state diagnostics: one fact, one code"):

| Fact | Code |
| --- | --- |
| settings declares `"extensions": []` | none (silent; chosen state) |
| entries exist on disk, filters removed all of them | `filtered-by-settings` |
| installed, and nothing it declares resolves to a file | `empty-package` |
| configured, no install on disk | `not-installed` |
| nothing configures it, nothing supplies it | `unknown-reference` |

### `installed` and `declaredPatterns` are discovered, not inferred

`PackageManager.listConfiguredPackages()` reports `installedPath` for a configured source that exists and omits
it for one that does not, so "the resolver never found it" is read from Pi rather than guessed from an empty
directory listing. `declaredPatterns` is read from the package's own `package.json#pi.extensions`, so an empty
package can quote what it declared instead of asserting it declared nothing. Both are facts about the artefact,
not about the profile.

### A generated instance's derived `[]` is not re-interpreted

`deliberatelyDisabled` now depends only on the settings entry, not on `known`. The generated-instance guard
(`8852a1a4e`) still empties the set for an instance directory, so a derived `[]` keeps reporting
`filtered-by-settings`. Reading it as intent would relabel a real fault as a chosen state.

### An exclusion-only reference reports lost behaviour, not emptiness

`!pattern` matches every name the pattern does not exclude, so iterating the complement reported `empty-package`
for every package in the agent dir that ships no extension — a warning about a package the profile never named,
about a state nothing can fix, and behaviour that loses nothing when the package is empty. Under the same
reference a package whose shipped entry was filtered out *is* reported: a complement selection carries
everything else, so its absence silently removes behaviour the profile meant to keep.

Selection is untouched. `openspec/changes/2026-12-03-negated-glob-grammar-compat` owns the grammar question and
its Stage 1 is gated on approval; this change only narrows which package-state diagnostics a negated reference
emits.

## Export surface

`src/extension-discovery.ts`:

- `DiscoveredPackage` — `root?: string` (was `string`), `+ installed: boolean`, `+ declaredPatterns: string[]`.
- `emptyPackageDiagnostic(pkg)` stays module-private; its codes gain `not-installed`.

Nothing else changes shape. `ImplicitExtensionDiscovery` and `SelectExtensionsResult` are untouched, so
`src/profile-resolver.ts`, `src/launcher/*`, and `src/switching/*` compile unchanged.

## Ordering

No migration or sequencing constraint: the diagnostics are computed per resolution, and a package's
`installed`/`declaredPatterns` are read at the same time its entries are. No persistence and no generated-artifact
format changes, so no version skew between a launcher and an already-generated instance.
