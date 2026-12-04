# Proposal

## Why

Profile reference lists (skills, extensions, mcps, tools) are additive: every entry contributes matching
identities to the selection. The matcher is minimatch 10.2.6 with its default nonegate: false, and the resolver
hands it any reference containing "*" or "?". A leading "!" therefore reads as negation, so such a reference
contributes everything except its pattern.

That reading is load-bearing today, not hypothetical. The live global profiles
/home/bitnom/.pi-profile-switch/profiles/leader.json and worker.json each declare
extensions: ["!**/*pi-core-tps-stats*"] as their only extension entry, and a measured resolver probe over three
discovered extensions selects alpha.ts and beta.ts and omits pi-core-tps-stats.ts. The same probe shows a bare
"!alpha" (no glob character) selects nothing and reports unknown-reference, because the resolver's own glob gate
never reaches minimatch for it.

The same "!" prefix means something else one layer away. Pi's own resource settings treat "!pattern" as an
exclusion: dist/core/package-manager.js splits "!", "+" and "-" override patterns, disables paths matching the "!"
patterns, and force-includes or force-excludes the others. The generator carries a user's native "!" entries
verbatim into the generated settings (src/settings-generator.ts:285-296), so one launch can hold a profile
reference "!X" (complement) and a settings entry "!X" (exclusion) with different meanings.

FT54 did not settle this. It rejected a "!"-glob only in the project half of an append definition, where
complement selection would widen the composed selection, and explicitly left the generic leading-"!" grammar
question outside that change; its design records the follow-up as not implemented. The SI plan records this bead
as plan pending, no implementation. A blanket parser change and a live-profile edit are both unauthorized. This
change is therefore the source-grounded migration/compat design a later, approved implementation tranche can
execute.

## What Changes

Plan only. This change adds no runtime behavior, schema field, parser change, or profile edit. It records:

- the measured grammar and every code path that consumes it;
- the collision with Pi's native "!" grammar, including the generated-settings path where both appear;
- options and rejected alternatives;
- the recommended staged compat/migration, naming the live consumers and their equivalence check;
- the failing-first test plan for each stage.

## Impact

- Shipped behavior today: none. Documentation only.
- Decisions affected later: the resource-reference grammar, the README reference syntax, and generated-settings
  compatibility.
- Approval: the Stage 2 semantics change requires SI/operator approval and an ADR; migrating the live profiles is
  operator action, not a lane edit.
- Cost if the recommendation is wrong: no runtime cost now. Stage 2 is hard to reverse once profiles are migrated,
  which is why it carries its own ADR and equivalence gate.

## Doc Impact

- docs/prd.md: none at plan stage -- no positioning or non-goal changes. If Stage 2 lands, add one non-goal
  sentence: profile reference lists do not use minimatch's complement reading.
- docs/architecture/overview.md: none now -- no mechanism has changed. Stage 1 adds the grammar module to the
  module table; Stage 2 removes the duplicated glob predicates from the resolver, discovery, tool-reference and
  composition rows.
- CONTEXT.md: none now -- no shipped term. Stage 2 defines "exclusion reference" (the provisional term in
  design.md is not normative).
- docs/adr/: ADR required: reference-negation-grammar (Stage 2; next available number, 0023 at plan time). None is
  written now because the decision is not approved.
- README.md and README.zh-CN.md: none now. Stage 1 adds the grammar statement; Stage 2 adds the exclusion form and
  the migration note.

## Non-goals and authorization

- No blanket parser change, no nonegate switch, no schema field, no new profile option.
- No live profile edit under /home/bitnom/.pi-profile-switch/profiles, no install, reload, pin, or service change.
- No change to the FT54 append-project guard.
- This proposal does not authorize Stage 1 or Stage 2; each stage needs its own approval (design.md section 9).
