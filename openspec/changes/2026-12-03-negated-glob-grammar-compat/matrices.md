# Matrices

## 1. Matcher measurement (minimatch 10.2.6, default options)

Command, run in src/pi-extensions/pi-profile-switch after npm ci --ignore-scripts:

    node -e "const {minimatch}=require('minimatch'); const pats=['!internal-*','!!internal-*','!!!internal-*','!internal','![ab]','!(internal-x)']; const names=['internal-a','internal-x','alpha','x']; for (const p of pats) console.log(p, names.map(n=>n+'='+minimatch(n,p)).join(' '));"

Output:

| pattern | internal-a | internal-x | alpha | x |
| --- | --- | --- | --- | --- |
| !internal-* | false | false | true | true |
| !!internal-* | true | true | false | false |
| !!!internal-* | false | false | true | true |
| !internal | true | true | true | true |
| ![ab] | true | true | true | true |
| !(internal-x) | true | true | true | true |

Reading: a single leading "!" negates; an even number of leading "!" does not; bracket and extglob forms are
complements at the matcher. The resolver only calls the matcher for references containing "*" or "?", so the last
three rows never occur in profile resolution (they are literal references instead).

## 2. Resolver probe (temporary vitest, deleted after the run)

Fixture: extensions alpha.ts, beta.ts, pi-core-tps-stats.ts; global-source profile; the reference as the only
extensions entry; resolveProfile with real discoverExtensions.

| reference | selected | diagnostics |
| --- | --- | --- |
| !**/*pi-core-tps-stats* | alpha.ts, beta.ts | none |
| ** | alpha.ts, beta.ts, pi-core-tps-stats.ts | none |
| !alpha | none | unknown-reference:!alpha |

## 3. Current behavior by reference form

| Form | Reaches minimatch | Matcher reading | Selection effect today | Failure channel today |
| --- | --- | --- | --- | --- |
| name | no | literal | exact identity, or nothing | per kind: skills/mcps diagnose unknown-reference; extensions diagnose; tools pass the raw name through |
| pat* or pat? | yes | glob union | union of matches | zero-match diagnostic, non-fatal |
| !pat* | yes | negation | union of the complement | zero-match diagnostic only if the complement is empty |
| !!pat* | yes | even parity, not negated | union of pat* | zero-match diagnostic |
| !name | no | literal | nothing unless an identity is literally "!name" | skills/mcps/extensions complain (measured for extensions: unknown-reference); tools pass through |
| ![ab] | no | literal | as !name | as above |
| !(x) | no | literal | as !name | as above |
| !glob in an overlay disable entry | yes | negation | disables the complement | zero-match warning on the unmatched channel |
| !glob in an append project half | no (guard) | n/a | rejected | CatalogError naming file, reference, reason |

## 4. Guard coverage today (profile-composition.ts:158-166, called :310)

| Definition | Project half !glob | Global half !glob | Bare !literal |
| --- | --- | --- | --- |
| global (replace or omitted strategy) | n/a | untouched; resolves as complement | literal |
| project, replace | untouched; resolves as complement | n/a | literal |
| project, append, composed | CatalogError (selection-inverting) | untouched in the global half | literal miss |
| project, append, standalone | CatalogError (selection-inverting) | n/a | literal miss |

Kinds covered: skills, extensions, mcps, tools (LIST_KINDS, profile-composition.ts:109). mcp_tools values are not
reference lists and are not minimatch-expanded, so they are outside the guard and outside this grammar.

## 5. Current versus proposed Stage 2 grammar

| Form | Today | Stage 2 (proposed, not implemented) |
| --- | --- | --- |
| name | literal | literal |
| pat* or pat? | glob union | glob union |
| !pat* | complement union | exclusion (subtract matches) |
| !name | literal miss | exclusion with a literal pattern |
| !!pat | parity: not negated when even | ambiguous negation error |
| \!name | literal name starting with backslash | literal name starting with "!" |
| list of only exclusions | resolves to nothing | error naming profile, kind, list and the fix |
| global/replace !glob | complement | exclusion |
| append project half !glob, composed | CatalogError (inverting) | CatalogError (append may not narrow; message updated) |
| append project half !glob, standalone | CatalogError | allowed (no base to narrow) |
| native settings !pattern | exclusion (Pi) | exclusion (Pi), never rewritten by this grammar |

## 6. Live-consumer equivalence

| Profile | Current list | Current effective extension selection | Migrated list (Stage 2) | Selection under Stage 2 | Equivalent |
| --- | --- | --- | --- | --- | --- |
| leader.json | ["!**/*pi-core-tps-stats*"] | every discovered extension except the match (fixture: alpha, beta of three) | ["**", "!**/*pi-core-tps-stats*"] | every extension except the match | yes, if the list change and the semantics switch land in one release |
| worker.json | same | same | same | same | yes, same condition |
| ask.json | none | native/unselected per its own declaration | unchanged | unchanged | n/a |

The equivalence for a mixed list is NOT automatic: under today's complement reading, !X unions everything except
X with the other entries, while under exclusion it only removes. The two live consumers have a single-entry list,
so the migration form is exact; any other consumer needs its own check.

## 7. Approval matrix

| Stage | Approval | Behavior change | Live edits | ADR | Spec delta |
| --- | --- | --- | --- | --- | --- |
| Stage 0 (this plan) | none beyond the bead | none | none | not yet | none (skip_specs) |
| Stage 1 | A1 | diagnostics + docs only; selection sets unchanged | none | no | yes (diagnostic) |
| Stage 2 | A2 | exclusion semantics; breaking | operator migrates two profiles | yes | yes (grammar + guard) |
| Stage 3 | after A2 | cleanup | none | no | no |
