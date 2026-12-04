# Design: negated-glob grammar compatibility for profile references

Status: plan only. This document records evidence and a recommendation. It commits no runtime change, no test
change and no profile edit; the bead and the SI plan both say plan pending, no implementation, and no blanket
parser change or live profile edit is authorized.

Sources: bead swarm-c0l.13; FT54 change openspec/changes/2026-11-11-project-profile-append-composition
(design.md "Open follow-ups" item 2, specs/resource-reference/spec.md "Negated glob reference guard in a composed
project half"); SI continuation
/home/bitnom/.overlord/continuations/self-improvement-leader-continuation-2026-11-11T0935Z.md line 58.

## 1. Measured current behavior

### 1.1 Matcher facts (minimatch 10.2.6, defaults)

Command (run in the package directory, dependency installed with npm ci --ignore-scripts):

    node -p "require('minimatch/package.json').version"
    node -e "const {minimatch}=require('minimatch'); ..."   # full form in matrices.md

| pattern | internal-a | alpha | reading |
| --- | --- | --- | --- |
| !internal-* | false | true | complement of internal-* (negation) |
| !!internal-* | true | false | even leading-bang parity: NOT negated; matches internal-* |
| !!!internal-* | false | true | odd parity: complement again |
| !internal | true | true | complement at the matcher, but the resolver never calls it (no glob char) |
| ![ab] | true | true | complement at the matcher, but never reached (no glob char) |
| !(internal-x) | true | true | leading ! is negation, not an extglob, at the matcher; never reached |

The last three rows are the important asymmetry: minimatch's grammar is broader than the grammar the resolver
gates on. The resolver expands only references containing "*" or "?" (src/profile-resolver.ts:274-276), so a bare
"!" or bracket/extglob form is a literal reference and never reaches the matcher.

### 1.2 Resolver behavior (measured with a temporary vitest probe, deleted after the run)

Fixture: three discovered extensions (alpha.ts, beta.ts, pi-core-tps-stats.ts), a global-source profile, the
reference as the only extensions entry.

| reference | selected | diagnostics |
| --- | --- | --- |
| !**/*pi-core-tps-stats* | alpha.ts, beta.ts | none |
| ** | alpha.ts, beta.ts, pi-core-tps-stats.ts | none |
| !alpha | none | unknown-reference:!alpha |

The first row is complement selection. The third row proves the literal gate: a bare "!name" is not a complement
selector in a profile; it is a literal reference that misses.

### 1.3 Live consumers (read-only survey)

Command: jq over /home/bitnom/.pi-profile-switch/profiles/{ask,leader,worker}.json selecting string entries that
start with "!".

| profile | negated references | location |
| --- | --- | --- |
| ask.json | none | - |
| leader.json | !**/*pi-core-tps-stats* | extensions[0], the only extension entry |
| worker.json | !**/*pi-core-tps-stats* | extensions[0], the only extension entry |

Both profiles therefore select every discovered extension except pi-core-tps-stats. A semantics change that
reinterprets "!" as exclusion without also migrating these two lists would silently reduce their extension
selection to nothing, because in an additive list an exclusion with no prior inclusion selects nothing.

### 1.4 Code paths that consume the grammar

| Site | Glob gate | Matcher | Current effect of a leading ! glob |
| --- | --- | --- | --- |
| src/profile-resolver.ts expandReferences (skills, mcps, tools) | isGlob, :274-276 | minimatch, :339 | union of the complement |
| src/extension-discovery.ts select | :231 | minimatch, :234 | union of the complement |
| src/switching/tool-references.ts session-start expansion | :81 | minimatch, :84 and :91 | union of the complement |
| src/profile-resolver.ts expandDisableEntries (overlay) | isGlob | minimatch, :295 | disables the complement |
| src/profile-composition.ts assertNoNegatedGlobs | isGlobReference, :147-150 | predicate only | rejects only the project half of append (:158-166, called :310) |

The predicates are duplicated: isGlob (resolver), the inline check in extension-discovery, the inline check in
tool-references, and isGlobReference (composition). They agree today because they are the same two characters,
but no test asserts that they agree, and a change to one would create kind-dependent grammar.

### 1.5 The collision with Pi's native grammar

Pi's own settings use the same prefix with a different meaning. In
/home/bitnom/.local/lib/pi-apothic-de24ae356/node/node_modules/@earendil-works/pi-coding-agent/dist/core/package-manager.js:

- getOverridePatterns (:562) keeps entries starting with "!", "+" or "-";
- isEnabledByOverrides (:565) maps "!" entries to excludes (pattern.slice(1)), disables matching paths, then
  applies "+" force-includes and "-" force-excludes.

src/settings-generator.ts:285-296 (userSkillExclusions) carries the user's native "!", "+" and "-" entries into
the generated settings. So in one launch, a profile reference "!X" (complement) and a generated settings entry
"!X" (exclusion) can coexist, and the same string has two meanings in the same product surface.

## 2. Why the append guard exists and why it survives

In append composition the global half is selected first and the project half adds to it. A complement reference
in the project half adds everything except its pattern to an already broad base: it widens the selection and
defeats the explicit base. FT54 therefore rejects it with "everything except" in the message.

Under the recommended exclusion grammar the *reason* changes but the *outcome* does not: a project-half exclusion
would narrow the composed selection, and the FT54 invariant is that append may add but never restrict. The guard
therefore stays for a composed append, with an updated message. A standalone append (no same-named global base)
has no base to narrow, so exclusions there are as safe as in a replacing definition; deciding that branch is part
of Stage 2, not of this plan.

## 3. Options

A. Document only: keep complement selection as the official grammar.
   Zero breakage; the live profiles keep working. But the same prefix keeps two meanings, the hazard is only
   described rather than removed, and every future reader must learn the exception.
B. Compatibility first (recommended Stage 1): one grammar module with today's semantics, characterization tests
   for every reference form, and a non-fatal diagnostic on a negated glob in a global or replacing definition.
   Selection sets do not change; users learn that "!" selects the complement and that a migration form exists.
C. Exclusion semantics (recommended target, Stage 2): one leading "!" subtracts matching identities from the
   kind's selection; minimatch runs with nonegate: true so the matcher no longer decides grammar; a list that
   contains only exclusions is a hard error with the migration hint. Matches Pi's native meaning and removes the
   ambiguity. Requires migrating the two live profiles in the same release.
D. Remove negation with no replacement (set nonegate: true only): "!" patterns match nothing (a literal ! name or
   a zero-match glob). This is the safe direction for selection, but it silently deletes the live profiles'
   extension selection; rejected without an explicit migration.

Rejected sub-options:

- Per-kind semantics (for example complement for extensions, exclusion for skills): rejected. It would make the
  same syntax mean different things by field and multiply the test matrix for no user benefit.
- Order-sensitive exclusion (gitignore-style last-match-wins): rejected in favour of order-insensitive exclusion.
  Pi's native overrides apply excludes regardless of position, and order-insensitivity makes a migrated form such
  as ["**", "!x"] equivalent to ["!x", "**"], which is easier to review and to test.
- Generic parser rewrite now: forbidden by the bead (no blanket parser change) and premature before approval.

## 4. Recommended target grammar (Stage 2, not implemented here)

| Form | Meaning |
| --- | --- |
| name | literal selection (unchanged) |
| pat* or pat? | glob union (unchanged) |
| !pat* or !name | exclusion: remove matching identities from this kind's selection; adds nothing |
| !!pat | ambiguous; rejected with a message that names the escape form (no parity toggling) |
| \!name | literal reference to a name that begins with "!" (mirrors Pi's ignore-rule escape) |
| list of only exclusions | error naming the profile, kind, list and the fix: add "**" or an explicit selection first |

Rules:

- Exclusion is evaluated against the same universe the kind already expands against, after all inclusions, and
  is order-insensitive.
- The four call sites in section 1.4 use the same parser and matcher; no call site keeps its own predicate.
- A composed append project half may not declare exclusions (guard retained, message updated). A standalone
  append and a replacing definition may.
- Native settings entries starting with "!" are not profile references and are never rewritten by this grammar;
  the generator continues to carry them through unchanged (settings-generator.ts:285-296).

Migration form for the live consumers: ["**", "!**/*pi-core-tps-stats*"]. Under exclusion semantics this selects
every extension except the match, which is exactly what the measured current form selects. It is NOT equivalent
under today's complement grammar (which would union all with all-but-the-match), so the list change and the
semantics switch must land in one release, with the equivalence check in section 6.

## 5. Export surface (Stage 2 sketch; nothing is exported now)

New internal module src/reference-grammar.ts, the single owner of the grammar:

- type ReferenceKind = "literal" | "glob" | "exclusion";
- interface ParsedReference { kind: ReferenceKind; pattern: string; escaped: boolean; source: string }
- class ReferenceGrammarError extends Error { code: "ambiguous-negation" | "negation-only"; reference: string }
- function parseReference(reference: string): ParsedReference
- function matchReference(name: string, reference: ParsedReference): boolean  (minimatch with nonegate: true)
- function assertSelectionResolves(kind: string, references: readonly ParsedReference[]): void  (raises
  ReferenceGrammarError for negation-only lists)

Call sites that switch, with their existing error contracts preserved:

| File | Change | Error contract |
| --- | --- | --- |
| src/profile-resolver.ts | expandReferences and expandDisableEntries use parseReference/matchReference | ActivationError for activation failures (unchanged) |
| src/extension-discovery.ts | select uses parseReference/matchReference | discovery diagnostics unchanged |
| src/switching/tool-references.ts | expansion uses parseReference/matchReference | dropped/legacy diagnostic fields unchanged |
| src/profile-composition.ts | assertNoNegatedGlobs consumes ParsedReference; scope narrowed per section 4 | CatalogError (unchanged) |

No package export is added; the module is internal to the extension.

## 6. Migration and compatibility procedure

Stage 1 (approval A1; non-breaking):

1. Add src/reference-grammar.ts with the current reading: parseReference classifies literal/glob/exclusion but
   matchReference keeps minimatch's default negation; no call site changes selection.
2. Move the four predicates onto parseReference, one call site per commit, with characterization tests that pin
   the selection set before and after each move.
3. Emit a non-fatal diagnostic (code negated-reference) when a global definition or a project replace definition
   declares a negated glob: "selects everything except X; the exclusion form is planned; see <doc>".
4. Document the current grammar in README.md and README.zh-CN.md and add the module to
   docs/architecture/overview.md. No spec delta for the diagnostic? A user-visible diagnostic is behavior, so
   the implementing change carries a resource-reference spec delta.

Verification: full suite plus the new cases; the existing selection tests must be byte-identical in outcome; a
read-only equivalence check resolves a copy of each live profile before and after and diffs the selected
extension paths.

Stage 2 (approval A2 + ADR reference-negation-grammar; breaking):

1. Switch matchReference to exclusion semantics with nonegate: true; add the negation-only error and the escape.
2. Migrate the two live profiles to ["**", "!**/*pi-core-tps-stats*"] in the same release window, under operator
   authority (a lane does not edit them). The equivalence check must show the same selected extension path set
   before and after; rollback is restoring the existing .bak files.
3. Update the append guard branch (composed vs standalone), the resource-reference spec, the README editions and
   the architecture overview.
4. Keep the characterization tests, renamed to the new truth table; add the failing-first Stage 2 cases in
   test-plan.md.

Stage 3 (cleanup): reject parity forms, add the escape, delete the duplicated predicates from the module table,
and keep the ADR's truth table as the contract.

## 7. Risks and falsifiers

- If SI decides the complement reading is the official grammar (Option A), Stage 2 is void; the Stage 1
  diagnostic wording must then say "supported complement selector", not "planned exclusion".
- If any profile outside the measured two mixes a complement with other references, the migrated form is not
  equivalent (the complement unions everything else, and "**" plus exclusion does the same only under exclusion
  semantics per-kind). Each consumer needs its own equivalence check; the survey here covers only this machine's
  three live profiles.
- If Pi's native "!" semantics change, the compatibility argument must be re-grounded against the installed dist
  at review time; the paths in section 1.5 are the source of record.
- A partial change that touches the resolver but not extension-discovery, tool-references or the overlay creates
  kind-dependent grammar, which is worse than today; the single module is the invariant.
- The guard's message is a user-facing contract (tests assert "everything except"); Stage 2 changes it, so the
  guard tests are in the task's named test paths (config rule: a task modifying assertions lists the files).

## 8. Fact to source checklist

| Fact | Source |
| --- | --- |
| minimatch version 10.2.6 and negation/parity readings | node -p require("minimatch/package.json").version; the matrix command in matrices.md |
| Resolver selection for !**/..., ** and !alpha | temporary vitest probe against three fixture extensions (deleted); the same fixture and assertions are specified in test-plan.md Stage 1 characterization |
| Code line references | src/profile-resolver.ts, src/extension-discovery.ts, src/switching/tool-references.ts, src/profile-composition.ts, src/settings-generator.ts at the cited lines |
| Live consumer lists | jq over /home/bitnom/.pi-profile-switch/profiles/{ask,leader,worker}.json (section 1.3) |
| Native "!" meaning | dist/core/package-manager.js:562-580 in the installed @earendil-works/pi-coding-agent package |
| FT54 scope and follow-up | openspec/changes/2026-11-11-project-profile-append-composition/design.md (Open follow-ups 2) and specs/resource-reference/spec.md (Negated glob reference guard) |
| Plan pending, no implementation | /home/bitnom/.overlord/continuations/self-improvement-leader-continuation-2026-11-11T0935Z.md line 58 |

## 9. Approval gates and deliberately not done

- A1 (Stage 1, non-breaking) is needed before any code: the grammar module, diagnostics, characterization tests
  and README/architecture edits.
- A2 (Stage 2, breaking) is needed before exclusion semantics: the ADR, the matcher switch, the guard revision and
  the spec/README updates.
- The live-profile migration is operator action; this plan supplies the exact list change and the equivalence
  check, not an edit.
- Deliberately not done here: no code, no tests, no schema field, no install, reload, pin, or service change, no
  edit under /home/bitnom/.pi-profile-switch, and no change to the FT54 guard.
