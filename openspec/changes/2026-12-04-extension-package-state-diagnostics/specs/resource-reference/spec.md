# Spec Delta

## MODIFIED Requirements

### Requirement: Failure behavior of extension references

An unknown literal SHALL produce a non-fatal diagnostic with discovered candidates and near-miss hints when
available. A relative path SHALL be skipped with a warning explaining the required absolute or home-relative
form; resolution MUST NOT guess its base directory. A nonexistent path or a selected package with no usable
entries SHALL be skipped with a warning stating the cause and correction.

Every configured user-scope package SHALL remain answerable by name or source alias, whether or not Pi resolves
an entry for it. A package's state SHALL be reported with one code per fact, and the message SHALL name the
evidence for that fact — the install root, the declared patterns, or the settings entry — so no state is reported
with another state's cause:

- an authored empty `extensions` list SHALL produce no diagnostic;
- entries that exist on disk but were all filtered out SHALL produce `filtered-by-settings`;
- an installed package whose declared entries resolve to no file on disk SHALL produce `empty-package`, quoting
  the declared patterns when there are any;
- a source that settings configure with no install on disk SHALL produce `not-installed`;
- a reference that nothing configures and nothing supplies SHALL produce `unknown-reference`.

An exclusion-only reference SHALL NOT report `empty-package` for a package that ships no extension, because a
complement selection keeps nothing of that package's behaviour; it SHALL still report `filtered-by-settings` for a
package whose shipped entry a filter removed, because that selection meant to keep it.

These failures SHALL NOT discard other usable references. Zero-match globs SHALL remain non-blocking. No failure
SHALL install a package or execute an extension during discovery. No failure described here SHALL be fatal or
change the child exit code.

#### Scenario: Unknown literal reference
- **WHEN** a reference matches no configured package, no extension name or alias, and no usable path
- **THEN** activation continues without that extension and warns with candidates and available near-miss hints

#### Scenario: Relative-path reference
- **WHEN** a profile supplies a relative extension path
- **THEN** activation continues, skips that reference, and warns that an absolute or home-relative path is required

#### Scenario: Package has no usable extension entries
- **WHEN** a selected package is installed but none of its declared extension entries exist on disk
- **THEN** activation continues, selects nothing from it, and reports `empty-package` naming the install root and
  the declared patterns

#### Scenario: Installed package declares no extensions
- **WHEN** a selected package is installed with no `pi.extensions` declaration at all
- **THEN** activation continues and reports `empty-package` stating that the package is installed and declares no
  extension entries, rather than that the reference could not be resolved

#### Scenario: Configured package is not installed
- **WHEN** settings configure a package source and no install exists on disk
- **THEN** activation continues and reports `not-installed` naming the source, stating the resolver never found it,
  rather than reporting an empty package

#### Scenario: Exclusion-only reference over a package with nothing to load
- **WHEN** a profile's only extension reference is a `!`-prefixed glob and a package in the agent directory ships
  no extension
- **THEN** no diagnostic is emitted for that package and no other reference's diagnostics are suppressed

#### Scenario: Exclusion-only reference over a filtered-out entry
- **WHEN** a profile's only extension reference is a `!`-prefixed glob and a package's shipped entry was removed by
  its settings filter
- **THEN** the package is reported as `filtered-by-settings`, because the complement selection carries it
