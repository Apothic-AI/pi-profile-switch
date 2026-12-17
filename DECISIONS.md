# Decisions — pi-profile-switch

Why each change to this component was made. Read this before changing the component;
append an entry after landing a change. A few lines per entry, not an essay.

## Template

- **Date:** YYYY-MM-DD
- **Problem:** what was wrong or what was needed
- **Change:** what was done
- **Why this approach:** why this way, and what was rejected
- **Tested:** what it was tested against, and what happened
- **If reverted:** what breaks

## Entries

### 2026-12-17 — an append-composed project half keeps the role it declares

- **Date:** 2026-12-17
- **Problem:** a project profile that declares `"promptStrategy": "append"` lost its `mode` field:
  `composeProfileDefinitions` assigns an explicit list of fields into the composed definition, and
  `mode` was not on it, so the composed definition named no role. The launcher then dropped the
  inherited `PI_MODE` (it is deleted before the profile is consulted) and exported none, and the
  spawned Pi carried no role at all. Measured live on the overlord lane (swarm-8ue44): its project
  profile `/home/bitnom/.overlord/.pi/profiles/leader.json` declares `"mode": "leader"`, but
  `resolveInitialProfile` returned `declaredMode: undefined` for `/home/bitnom/.overlord` while
  `/home/bitnom/.sysops` and `/home/bitnom/Code/yellowstone` (no append project half) returned
  `leader`. The field was added to profiles on 2026-12-03 (the entry below) and to ADR-0022's
  composition only afterwards, so the omission was an oversight, not a decision.
- **Change:** the composed definition carries the project half's own `mode` unchanged, and only when
  the project half declares one.
- **Why this approach:** the schema already promises that a declared mode is exported as `PI_MODE`,
  and the composed definition is what the launcher reads, so the fix brings the behaviour back in
  line with the documented contract instead of adding a new one. The role is the project half's own
  declaration rather than a merged scalar: an undeclared project half leaves the composite
  undeclared instead of inheriting the base's role, so no lane gains a launch identity it did not
  ask for. Rejected: inheriting the global half's role (`project.mode ?? global.mode`), which would
  also give `PI_MODE` to every lane whose project half omits it — a fleet-wide change to launch
  identity that no bead asked for, and one this change cannot live-verify while the fleet is paused.
  Rejected: editing the overlord's profile or removing its append composition, which is the
  copy-drift failure ADR-0022 exists to remove.
- **Tested:** `test/profile-composition.test.ts` (a declared project mode is carried; an undeclared
  one leaves the composite undeclared; a standalone project half keeps its own) and
  `test/initial-profile.test.ts` (the resolved launch role for a trusted project whose append
  project half declares one, and the undeclared case). Red before the change: with the carry
  disabled, exactly those two assertions fail and the other 98 pass; green after: 100 passed in the
  two files. Measured after the change: `resolveInitialProfile` returns `declaredMode: "leader"` for
  `/home/bitnom/.overlord`, unchanged for the two control directories.
- **If reverted:** every lane whose project profile is append-composed starts with no `PI_MODE`
  again, so it runs as `mode:native` and loses its role contract (swarm-8ue44).

### 2026-12-03 — a profile may name the role it launches as

- **Date:** 2026-12-03
- **Problem:** lanes restored through a recorded `pi-profile --session <uuid>` line started with no
  `PI_MODE`, so pi-modes activated nothing and 18 live lanes ran as `mode:native` (swarm-vcr9).
  After a reboot herdr replays the recorded launcher command, which carries no role; the profile
  the launcher applies was `leader` in every measured case, but that fact reached nothing the
  spawned Pi could read.
- **Change:** profiles accept an optional `mode` field (schema, catalog parser, field reference).
  `spawnPi` builds the child environment through a new `buildPiEnv`: a declared mode is exported as
  `PI_MODE`, `PI_PROFILE` is filled in from the applied profile when no spawner set one, and
  `PI_MODE_CONFIRM_PROJECT=1` is added when the project is trusted. A profile that declares no mode
  gets no role, and the launcher prints one `pi-profile: role:` line naming the profile and saying
  the role is unknown.
- **Why this approach:** the role is derived from the artifact that decides what the lane is, so it
  survives anything that shortens the command line. Rejected: mapping the profile *name* to a mode
  (a naming convention is not a declaration, and it would label `ask` and `review` by accident);
  reading pil's role records (a second source of truth, and pi-profile does not know the lane name);
  refusing roleless launches (the builtin default and `ask` are legitimate non-role launches, so a
  refusal would break the launcher's normal use); defaulting to `worker` (a confident lie about
  provenance, and a leader lane labelled a worker is worse than an unlabelled one).
- **Tested:** `test/launch-identity.test.ts` (unit on `buildPiEnv`; integration with a stub `pi` that
  records its own `/proc/self/environ`, including a restore-shaped launch with no role on the command
  line). The positive control against the live pre-fix launcher and the same profile is recorded in
  the lane report; `lane-mode-native.py` still reports a plain-shell `pi` as roleless.
- **If reverted:** a lane restored from a recorded launcher line starts roleless again, silently as
  far as its own session is concerned; pi-modes activates nothing and the lane runs as
  `mode:native` until someone restarts it with a role.
- **Boundaries:** `PI_MODE` is a launch input, so an in-session `/profile use` cannot change it —
  the role is frozen for the process exactly as `PI_CODING_AGENT_DIR` is, and changing a lane's
  role is a relaunch. A declared `mode` is not resolved by the launcher: whether `modes/<key>.json`
  exists, and whether a project definition of it has been approved, stays pi-modes' decision, which
  reports an unavailable key loudly at startup. Re-implementing that resolution here would be a
  second, disagreeing answer.

### 2026-12-03 — a profile that declares no role does not inherit its parent's

- **Date:** 2026-12-03
- **Problem:** the vcr9 change set `PI_MODE` when the applied profile declared a `mode` but never
  cleared an inherited one, so the "no default" rule was inverted in the only case that mattered:
  an unlabelled child was silently labelled by its parent. Measured against the repo launcher, a
  parent with `PI_MODE=leader PI_PROFILE=leader`: `pi-profile ask` produced a child with
  `PI_MODE=leader`, although `ask` declares no `mode`, and the `pi-profile: role:` report did not
  fire — it tests the built environment for absence, which inheritance made false. The label was
  wrong *and* silent.
- **Change:** `buildPiEnv` deletes `PI_MODE` from the child environment before consulting the
  profile's declaration. A declared `mode` sets it; no declaration leaves no key at all. No default
  is substituted.
- **Why this approach:** the applied profile is the only source of this launch's role, and an
  inherited value is the parent's launch, not this one's declaration. Rejected: defaulting one
  (already rejected in the vcr9 entry — a worker label on a lane of unknown provenance is a
  confident lie); warning instead of clearing (the child stays mislabelled while the warning
  scrolls past); reading an inherited `PI_MODE` as the spawner's choice (it is not a statement about
  this launch — the spawner would have had to write `PI_MODE=… pi-profile`, and a declared `mode`
  outranks that anyway, so the two halves would disagree about which input is authoritative).
- **Tested:** `test/launch-identity.test.ts`: unit cases for a declared mode over an inherited one,
  a declarationless profile over an inherited one (key absence, via `"PI_MODE" in env`), and a
  declarationless profile under a clean parent; plus integration through a stub `pi` that records
  `/proc/$$/environ`, including a launch whose own environment carries `PI_MODE=leader`. Before the
  change 4 of 11 failed (including the inherited-role unit case and the pre-existing integration
  case); after it 11/11 pass on three consecutive runs, `tsc --noEmit` is clean, and the shim
  end-to-end lines are in the lane report. The unit test that previously asserted an inherited role
  was left alone now asserts it is dropped: that test encoded the defect, which is why the defect
  survived review.
- **If reverted:** `pi-profile ask`, and every launch of the builtin default, started from any lane
  inherits that lane's `PI_MODE`; pi-modes then activates the parent's role text for a child that
  declared none, and the roleless report is suppressed, so nothing says the role was borrowed.
- **Boundaries:** `PI_PROFILE` is deliberately unchanged — see the next entry. `PI_MODE_CONFIRM_PROJECT`
  is likewise still inherited; without a `PI_MODE` it is inert (pi-modes reads it only when
  `PI_MODE` resolved a selection at startup), so it is a leftover rather than a role, and clearing it
  was left out of a change whose subject is the role.

### 2026-12-03 — wire the child's exit before awaiting the pid write

- **Date:** 2026-12-03
- **Problem:** `spawnPi` awaited the pid-file write *before* attaching the child's `error`/`exit`
  listeners. A child that exits during that await emits `exit` with no listener, and an emitted event
  is not replayed: the launch's top-level await never settles, and Node exits 13
  (`Detected unsettled top-level await`) saying nothing about the child. Found while verifying the
  entry above — integration runs intermittently exited 13 on a stub `pi` that returns immediately,
  with the failing case moving between runs. The shape reproduces 3/3 in isolation: spawn, await a
  write, then attach listeners.
- **Change:** build the exit promise and attach signal forwarding immediately after `spawn`, then
  await the pid write, then await the child. A no-op catch is attached to the exit promise so that a
  spawn error arriving during the pid write is not an unhandled rejection that kills the launcher
  before it can report it.
- **Why this approach:** nothing can recover an event that was emitted unlistened, so the ordering
  is the fix. Rejected: retrying or respawning (a lost exit is not a transient failure); writing the
  pid before spawning (the pid does not exist yet); leaving it as a known flake (it converts a
  reported child status into a silent exit code, and it makes every launcher test non-deterministic).
- **Tested:** the isolated reproduction exits 13 on all three runs with the old order and settles on
  all three with the new one; `test/launch-identity.test.ts` is 11/11 on three consecutive runs;
  `tsc --noEmit` clean. No unit test pins the ordering: a test would have to control the duration of
  an fs write, which would test the test.
- **If reverted:** a `pi` that fails fast (bad arguments, missing model, missing binary) can leave the
  launcher exiting 13 with no output instead of reporting the child's own status, at whatever rate
  the machine happens to lose that race.

### 2026-12-03 — `PI_PROFILE` describes the launch selection, not the resolved role

- **Date:** 2026-12-03
- **Problem:** a reader takes `PI_PROFILE` to name the role, but it is carried rather than
  overwritten, so `pi-profile worker` run from a lane whose own `PI_PROFILE` is `leader` produces
  `PI_MODE=worker` with `PI_PROFILE=leader`. The pair looks inconsistent unless the contract is
  stated.
- **Change:** documentation only (README, launch-identity section); no behaviour change.
- **Why this approach:** the carry is deliberate — ADR-0020 makes `PI_PROFILE` an explicit launch
  selection, the code says a spawner that set one made a choice, and a test pins it. It is not,
  however, uncontested: fleet tooling reads `PI_PROFILE` from a lane's environment as *that lane's*
  profile (`~/.overlord/tools/restart-fleet.py` compares it against the role file and the instance
  plan; `relaunch-lane-monorepo.sh` reads it back and re-launches with it; the `lane` tool lists it
  among the contract keys). Under the alternative rule — `PI_PROFILE` always the applied profile —
  every one of those readers becomes truthful, and nested launches still resolve the lane's profile,
  because the applied profile *is* the lane's profile. The only thing the carry preserves is a
  selection that a positional name already overrode (`PI_PROFILE=worker pi-profile ask`), which is
  hard to defend as the intended reading. Recorded here so the decision is visible rather than
  rediscovered; reversing it is a one-line change plus the two assertions that pin the carry.
- **Tested:** documentation only; the existing carry assertions still pass (`lets the applied profile
  outrank an inherited role`, `carries the spawner's PI_PROFILE`).
- **If reverted:** nothing breaks — this entry records a contract, and the behaviour it describes is
  unchanged either way.
- **Date:** 2026-12-03
- **Problem:** bead `swarm-c0l.12` (FT54 follow-up) recorded that a profile cannot restrict
  project-scope `.pi/skills` and `.pi/extensions`, but left open which boundaries *can* be enforced
  and by what mechanism. Without measured answers, any later "enforced" claim is unfalsifiable —
  and the existing ADR-0005 sentence about `defaultProjectTrust: "never"` is stronger than the
  runtime warrants.
- **Change:** added `docs/design/project-resource-boundaries.md` (design + measured evidence, an
  explicit not-enforceable list and a recommendation) and
  `scripts/verify-project-resource-boundaries.mjs` (20-assertion re-measurement of every claim
  against the installed Pi). Amended ADR-0005's suppression bullet with the dated correction. No
  runtime, schema, settings or profile-vocabulary change.
- **Why this approach:** measuring at the runtime layer (`SettingsManager` + `DefaultResourceLoader`
  + `resolveProjectTrusted`, the same code the CLI calls) keeps the evidence honest without
  launching a live Pi lane or touching live state; OS levers are measured in disposable scopes and
  namespaces. Rejected: adding a vitest case (the package's `node_modules` are absent in this
  worktree and installing was out of scope), and adding profile fields (the measurement shows the
  profile's settings arrays cannot reach project scope at all, so a profile field would be a claim
  with nothing behind it).
- **Tested:** `node scripts/verify-project-resource-boundaries.mjs` → 20 passed, 0 failed,
  0 skipped on this host (Pi 1.8.0, kernel 7.2.12, cgroup v2, bwrap 0.12.0). The harness redirects
  `HOME` to a fixture, so the operator's skill set never enters it. Fails before the change (the
  script does not exist) and fails on a deliberately inverted expectation (see the design §10 and
  the lane report); it is not a gate that passes either way.
- **If reverted:** the package loses its only measurement of the project-resource boundary; the
  N7 capability gap remains a prose claim, the ADR-0005 correction is lost, and a later Pi change
  that closes the gap would go unnoticed.

### 2026-12-04 — one package state, one diagnostic code (swarm-iq2)

- **Date:** 2026-12-04
- **Problem:** five different facts produced one line: an installed package that declares nothing, one whose
  declared entry is missing, one whose entry a filter removed, one configured but never installed, and one
  nothing configures, all reported as `unknown-reference` — "unknown extension … no installed package … matches
  it. Install the extension or correct the reference". The sentence is false for an installed package, and the
  remedy it names is wrong for every case but the last. The `empty-package` code that was supposed to carry the
  first case was unreachable: Pi surfaces a package only through a resource it produced, discovery kept only
  packages with `known` entries, so every package that entered the model had `filteredOut === true`.
- **Change:** discovery carries every configured user-scope source, with `installed` and `declaredPatterns` read
  from `listConfiguredPackages()` and the package's own manifest, and `root` optional. `empty-package` states the
  install root and the declared patterns; `not-installed` is new for a configured source with no install;
  `unknown-reference` is narrowed to a reference nothing configures. An exclusion-only reference no longer
  reports `empty-package` for a package that ships nothing, but still reports `filtered-by-settings`.
- **Why this approach:** the facts come from Pi's own resolution and the package's manifest rather than from
  inferring intent, and each code answers exactly one question, so a reader can filter on it. Rejected: keeping
  one code and varying the message (a code is what status output and tests assert on, and the brief's defect is
  precisely that one code answered two questions); reading a generated instance's derived `[]` as intent (would
  relabel the beads fault as "not a fault", the failure `8852a1a4e` exists to prevent); silencing the complement
  case entirely (would hide the real beads-extension filter fault, which still loses a lane's extension).
- **Tested:** `npx vitest run test/extension-discovery.test.ts test/profile-resolver.test.ts` → 41 + 99 passed.
  Full suite: 1030 passed, 2 failed — both failures reproduce identically with this change stashed
  (`test/resource-selection-docs.test.ts` internal link to the absent `docs/adr/0020-…`;
  `test/openspec-change-tasks.test.ts` unticked task 4.1 in `2026-12-03-negated-glob-grammar-compat`). Live
  read-only probe: the real `~/.pi/agent` with the fleet's `!**/*pi-core-tps-stats*` reference selects 38 entries
  and emits no diagnostic; a generated instance still reports `filtered-by-settings` for `pi-beads-extension` and
  `@99percentpeople/pi-thinking-fold`, both truthfully (the first self-heals on regeneration, the second is the
  recorded derived-`[]` trade-off). `npx tsc --noEmit` blocked only by the pre-existing missing
  `@earendil-works/pi-ai/compat` fixture dependency.
- **If reverted:** an installed package with no extension goes back to being reported as "unknown extension … no
  installed package matches it", the `empty-package` code goes back to being unreachable, and a profile that names
  a configured-but-uninstalled source loses the distinction between "install it" and "fix the reference".

### 2026-12-04 — a space-local skill root is not governed by a fleet-wide allowlist (SWARM-9CTE)

- **Date:** 2026-12-04
- **Problem:** three stacked gates hid a skill that was installed, readable and referenced by its space. A
  profile's `skills` list is a fleet-wide allowlist over discovery, so a space-local copy
  (`~/.sysops/skills/<name>`) was never in the reference vocabulary at all; and a same-name fleet copy
  (`~/.agents/skills/<name>`) was materialised as an explicit `-<path>` denial by the "deny everything not
  selected" generator. Both failed **silently**: the generated settings and the injected skill list looked
  complete, and nothing named what had been left out. The counts did not reconcile either ("163 scanned, 19
  allowlisted, 17 surfaced, 19 injected") because no surface named its population.
- **Change:** `space-skills.ts` resolves the lane's space root (nearest ancestor carrying BOTH
  `.pi/launch.env` — the marker `pil` reads — and `AGENTS.md`, the two files `spaces/AGENTS.md` names as
  the space contract) and its `skills/` directory. `discoverSkills` loads that root with Pi's own
  `loadSkillsFromDir`, tags the entries `scope: "space"`, and merges them **space-first**: a same-name fleet
  entry is replaced, and its path is recorded as `shadowedFilePath`. The resolver appends space skills to the
  selection after profile expansion and before overlay narrowing (so `/profile disable skill:<name>` still
  works); the settings generator emits the space path as an **allow** and the shadowed fleet path as a
  **denial**. A new `skill-selection-report.ts` accounts for every entry: `scanned = surfaced + unsurfaced`,
  each surfaced entry names its route (`profile-allowlist`, `auto-discovered`, `space-local`,
  `package-allowlist`, `native`), each unsurfaced one names its reason, and superseded fleet copies are
  counted separately. The report is written to `skill-selection.json` and rendered by `/profile status`.
- **Why this approach:** the decision has to be *space-scoped*, not a hand-maintained name list — two lanes on
  different spaces must see different space-local sets from the same profile file. Deriving the root from the
  cwd's own space marker does that with no profile edit and no fleet-wide grant; the space is the more specific
  scope, so space-first precedence matches Pi's own project-over-user rule. Chosen over (a) adding every space
  skill to each profile (fleet-wide grant for a space procedure, and the next space repeats the omission), (b)
  only lifting the denial (omission is not enumeration: the path must be positively allowed or Pi never scans
  it), and (c) using the pi-hermes-memory `project-skill-discovery` handler (it works, but it is an extension
  side-channel with different rules; the rule now lives in the selector, and the hermes route is documented as
  intentional below).
- **The pi-hermes-memory bypass is intentional, and now documented:** that extension contributes
  `~/.pi/agent/pi-hermes-memory/skills` (global procedural memory it writes itself) and
  `~/.pi/agent/projects-memory/<space>/skills` (space-scoped) after profile discovery. It is memory the
  extension owns, not a profile-selectable capability, and closing it would break the extension's own
  `/memory-skills` contract. The report states this caveat in `notes` so the two routes are visible instead of
  silent; there is one rule — fleet allowlist for fleet resources, space scope for space resources, extension
  memory for extension memory.
- **Tested against (instrument first):** the discovery probe used Pi's real loader, not a grep; counts were
  JSON-parsed. Baseline before the change: `discoverSkills` at `~/.sysops`, `~/.overlord` and a yellowstone
  worktree all returned 145 user-scope entries, flyio resolving to
  `~/.agents/skills/flyio-account-migration/SKILL.md`, and the string `sysops` appearing in none of the six
  newest instance arrays. After the change the same probe returns the space entry for the owning space only;
  the generated array contains `/home/bitnom/.sysops/skills/flyio-account-migration/SKILL.md` as an allow and
  `-/home/bitnom/.agents/skills/flyio-account-migration/SKILL.md` as a denial. Tests carry positive controls:
  one known allow and one known denial must both be counted (`test/space-skills.test.ts`,
  `test/skill-selection-report.test.ts`). The instrument lesson generalises: a text pattern anchored `^-` can
  never match a JSON array element (`  "-/path"`), so an instrument that counts serialisation with grep reports
  a confident zero — parse the format you are measuring, and make something known-positive pass through it.
- **If reverted:** space-local skills go back to being invisible in the lane that owns them, a same-name fleet
  copy silently wins over the space copy, and the unsurfaced population becomes undisclosed again — the next
  space-local install repeats the silent omission. The report is also the only place the two visibility routes
  are reconciled, so reverting it restores the unreconciling arithmetic.

### 2026-12-04 — a space skill is a LIVE root, not a generation-time snapshot (SWARM-5VSJ)

- **Date:** 2026-12-04
- **Problem:** the SWARM-9CTE claim ("verified on two real lanes … space-scoping") did not survive a probe. Three observations, kept apart because they were previously conflated:
  1. **The space walk scanned correctly; the persisted allow was a per-file snapshot.** `discoverSkills` found the space skill at generation and the generator wrote that `SKILL.md` path as an allow. A skill installed into the space AFTER the lane was generated — the sysops probe — was absent from a freshly started Pi even though `skillSelection.spaceRoot` recorded the space root and the scan counted 145 skills. Measured: old code, probe created after generation, `pi -p --no-session` against a copy of that instance → 20 names, probe ABSENT; new code, same timing → 21 names, probe PRESENT. `<space>/skills` is not a native Pi root, so a file-level allow cannot see a later file.
  2. **Same-realpath collision.** In the `~/.overlord` space the generator wrote `/home/bitnom/.overlord/skills/llm-provider-benchmark/SKILL.md` as an allow AND `-/home/bitnom/.agents/skills/llm-provider-benchmark/SKILL.md` as a denial. `realpath()` of both is the same file, because the fleet path is a symlink to the space path, and the report asserted the space copy won "because the fleet path is denied" — a precedence the generator never established. On this Pi build the skill surfaced anyway (14 names, `llm-provider-benchmark` present), so the claimed runtime "denial wins" effect did NOT reproduce; the contradiction and the false report note are the defect. The same collision was present for `overlord-operations` and `subrouter-provider-pin`.
  3. **The claimed 13+ entry variance was not run-to-run nondeterminism.** `launch-A5sKGR` is a LEADER instance (19 resolved skills, 154 entries); `launch-GRaiL7` is WORKER (7 resolved, 166). 166−154 = 12 fewer denials, exactly the leader profile's 12 extra selections; `flyio-account-migration` has no denial there because the leader *selects* it. Two consecutive generations from identical inputs (separate processes, same runtime dir) produced byte-identical settings and pi-profile. Discovery order still leaked filesystem order into the array, so determinism is now guaranteed by canonical sorting rather than by a stable readdir.
- **Change:** `spaceSkillEntries` (settings-generator.ts) emits the space's **skills directory** as an allow whenever the lane has a space — even when zero skills were scanned and even when the directory does not exist yet — and denies space skills the plan did not select. It emits the shadow denial only when the fleet path's realpath differs; a same-realpath alias becomes a `SkillSelectionCollision` and no denial. A user's own `-` exclusion naming the same file is reported as `same-realpath-user-exclusion` and left as written. Generated entries are canonically sorted (allows, then denials, each sorted) so readdir order cannot reach the output. `skill-selection-report.ts` records `spaceRootWalked`, `spaceSkillsDir`, `collisions`, `sameRealpath` on superseded entries, states "no space" vs "space with no skills/ directory", and sorts its lists. `/profile status` renders the root/dir, the collision resolution, and the same-realpath case. `bin/pi-profile.ts` and `switch-profile.ts` pass the resolved directory (not an existence-filtered list) for the default profile.
- **Why this approach:** a directory allow is the only representation Pi re-scans without a regeneration. Rejected: keeping per-file allows and re-generating on every Pi start (a lane's settings are fixed at launch, and the ephemeral probe starts Pi against a generated instance); lifting the denial while leaving the path implicit (omission is not enumeration); and calling the instance variance "nondeterminism" (it is a profile difference, and a fix aimed at it would have chased the wrong input). The same-realpath rule is applied only to generated denials; a user's explicit exclusion is reported, not overridden, because that is the user's intent.
- **Named defect in the previous lane's tests:** `test/space-skills.test.ts` › "positively enumerates the space path as an ALLOW and denies the shadowed fleet path" asserted a per-file allow. That property is satisfied by the generation-time snapshot and is blind to the actual failure (a skill installed later, or a fresh Pi); it passed while the feature did not work, so it is part of the defect, not evidence for the feature. The "same-name space copy wins …" test also never covered a symlink alias, so the collision was untested. Both were strengthened, not weakened: the allow must be the directory, a late skill must fall inside an allowed root, the alias must emit no denial plus a reported collision, discovery order is reversed and must not change the output, and a second generation into the same dir must be byte-identical.
- **Tested against (instrument first):** old code extracted with `git archive HEAD` (0 occurrences of `spaceSkillsDir`), new code from the worktree; both launched from the space root with the probe absent, the instance copied out of the swept instances root before the probe was restored, then `PI_CODING_AGENT_DIR=<copy> pi -p --no-session -t read,ls,find,grep --mode json` with the probe name NEVER in the prompt. Worktree: old 20 names/probe absent, new 21/probe present. `~/.overlord`, private `PI_PROFILE_SWITCH_DIR` so no cross-lane instance race: old 170 entries with allow+deny sharing one realpath, no collisions; new 165 entries with the space dir as the only allow, no same-realpath denial, 3 reported collisions, and a Pi cell showing `llm-provider-benchmark`, `overlord-operations` and `subrouter-provider-pin` surfaced while the worktree probe stayed absent (isolation). Determinism: two separate processes into one runtime dir → 167/167 identical entries and identical `skill-selection.json`; report reconciles (scanned 146 = surfaced 8 + unsurfaced 138) and the probe is `via: "space-local"`. `npx vitest run` → 2 pre-existing failures only (`test/openspec-change-tasks.test.ts` unticked task, `test/resource-selection-docs.test.ts` missing ADR link); `npx tsc --noEmit` → only the pre-existing missing `@earendil-works/pi-ai/compat` fixture dependency (the previous lane's `DiscoveredExtensions` type import was also missing and is fixed).
- **If reverted:** a space skill installed after a lane's launch is invisible in that space again (the sysops probe result), the generator again writes mutually negating allow/deny for a symlinked fleet skill while the report asserts a precedence it does not establish, and entry order goes back to readdir order, so "every exclusion has a reason" describes a different array each run.

### 2026-12-08 — a negative glob subtracts; minimatch's `!` complement adds (swarm-t4c2)

- **Date:** 2026-12-08
- **Problem:** `select()` only ever called `byPath.set()`, so `"!pat"` reached `minimatch`,
  which reads a leading `!` as *the complement*. `["**/*", "!**/*pi-core-tps-stats*"]`
  therefore added every name that did not match the exclusion and re-added the one that
  did; measured on origin/master, `grep -c byPath.delete` = 0. Negative-only declarations
  (`["!**/*pi-core-tps-stats*"]`, which is what the live leader and worker profiles
  declare) appeared to work only because the complement of an exclusion is "everything
  else". The one-commit branch `ad7e7332a` (2026-11-23, merge-base `285153edb`) fixed the
  mixed case and its tests were never landed; master had meanwhile added the
  `filteredOut` diagnostic handling in `f0749ac2f` (swarm-iq2), so a plain cherry-pick
  merged textually and turned that handling into dead code — an existing test caught it.
- **Change:** references are partitioned into positive and negative at the top of
  `select()`. One `excludedBy()` predicate (entry id or package name, matched against
  every negative pattern) gates both `add()` and the exclusion-only base
  (`this.list()`), so an excluded entry never enters `byPath` and never reaches
  `onSelect`. The exclusion-only `filteredOut` report is emitted where the base is built,
  skipping packages an exclusion names; the positive branches keep their own diagnostics
  but stay silent for a package an exclusion names, because that exclusion is a decision,
  not a fault.
- **Why this approach:** subtracting inside `add()` keeps the provenance callback honest
  — a trace must not name a reference as the producer of an entry the selection dropped.
  Partitioning makes exclusion order-independent (a negative written before a positive
  cannot lose to a later re-add) and stops a negative reference from being reported as
  `unmatched`/`zero-match`, because it names no package. Rejected: the branch's
  post-loop `byPath.delete()` (correct selection, but `onSelect` fires for dropped
  entries, and it silently removed the filtered-out report that master's test pins);
  dropping negatives from `references` without the exclusion-only base (turns
  `["!pat"]` into an empty selection); leaning on minimatch's complement (the defect).
- **Tested:** package `vitest run` → 1050 passed, 2 failed — both pre-existing
  documentation tests (`resource-selection-docs`, `openspec-change-tasks`), red on
  master's block too. `tsc --noEmit` → only the pre-existing missing
  `@earendil-works/pi-ai/compat` fixture dependency. New tests: mixed positive+negative
  subtracts the named entry; a mixed selection still reports a filtered-out package the
  exclusion does not name and is silent when it does; an excluded entry never reaches
  `onSelect`. The bead's own reproduction stands: master's source plus these tests fails
  "negative extension globs exclude only matching ids after positive selection" with
  `pi-core-tps-stats` present, and passes with the fix.
- **If reverted:** an exclusion written beside any positive reference stops excluding, so
  a profile that says "these, and everything except X" loads X — the narrow real-world
  shape is adding one `npm:` entry to the leader/worker profiles that today declare the
  exclusion alone, at which point `pi-core-tps-stats` loads again with no diagnostic
  naming it.

### 2026-12-12 — the profile model wins on resume; a recorded session model no longer silently overrides it (swarm-prmho)

- **Date:** 2026-12-12
- **Problem:** pi-profile wrote a profile's declared model only into the generated instance settings (`defaultProvider`/`defaultModel`, settings-generator.ts), and Pi consults settings defaults for a new session only. On `--session`/`--continue` resume Pi restores the model recorded in the session file (`dist/core/sdk.js:91-93`) and never reaches the settings default, so a persisted session model silently overrode the profile that launched the process. Measured live 2026-12-12 (40 pi lanes: 37 converged, 1 mismatch — packaging-costs under worker-qwen4-vast/deepseek with a recorded muse-ember-1.1 session — and 2 cannot-measure: relay-7zjr hibernated under a rez keeper, qwen4-worker behind a bare `pi-profile --session` argv): a profile edit could not move a resumed lane, and relaunch/rez resume (`pil --role <role> --session <path>`, no `--model` anywhere in the chain) never re-asserted it.
- **Change:** the launcher now re-asserts the applied profile's declared model (and declared thinking level) as explicit `--model`/`--thinking` ahead of the user's resume flags (`injectedProfileModelArgs` in `src/launcher/spawn.ts`, wired from `plan.model`/`plan.preserveRecordedModel` in `bin/pi-profile.ts`). Pi resolves an explicit launch model before restoring a recorded one (`dist/main.js:393,406`; the settings/scope branch at :430 is new-session only), so the profile wins on `--session`, `--continue`, `--fork`, `--session-id` and `--resume`. Never injected when the caller already chose (`--model`/`--provider`), on ephemeral `--no-session` launches, after Pi's `--` separator, or with no resume flag. New opt-in `preserveRecordedModel: true` (schema, catalog parser, resolver plan, composition per-field scalar) restores the old FT-32 recorded-model behaviour for profiles that want it. Docs updated: schema, README.md, README.zh-CN.md, skills/profile-config/SKILL.md, docs/model-selection.md (FT-32/FT-39 sections narrowed at launch only; in-session `/reload` and `/profile use` still never reset a running session).
- **Why this approach:** the launch `--model` is Pi's own documented precedence lever, so no session file is rewritten and no in-session reset happens. Rejected: editing session files (a second writer on a live conversation); calling `pi.setModel` at session start (indistinguishable from an operator choice on every later resume — the FT-32 hazard); injecting unconditionally (would break fresh-launch scope semantics, ephemeral launches, and explicit caller choices); fixing only pil/rez/relaunch (three more seams, and direct `pi-profile` launches stay broken).
- **Tested:** red first — unit 5 failed/205 passed and lifecycle 2 failed (recorded other-model won on both `--session` and `--continue`). Green: targeted unit 211 passed; lifecycle `-t swarm-prmho` 5 passed (profile wins on both legs, explicit `--model` neutrality, preserve opt-in on both legs). New gate `test/verify-profile-model-resume.sh` (merge set): real launcher + real pi, 3 checks passed, including a mutation arm (injection neutralised => unit arm red, source restored byte-identical by cmp). Full package suite: 1058 passed, 4 failed — 3 docs failures since fixed by the field rows (README/README.zh-CN/SKILL now cover the schema field; suite re-run below), 1 pre-existing openspec-change-tasks. `tsc --noEmit`: only the pre-existing `@earendil-works/pi-ai/compat` fixture error. Neighbours green: verify-test-sets (36 checks), verify-launcher-pin, verify-spawn-lane-profile (25), verify-relaunch-lane (23). One pre-existing docs failure remains and is not this change: `resource-selection-docs` flags the ADR-0020 internal link already present in README.md at the base commit.
- **If reverted:** a resumed or relaunched lane silently keeps whatever model its session file recorded, regardless of the profile that launches it — the packaging-costs shape — and profile edits stop converging resumed lanes with nothing naming the override.
### 2026-12-16 — the declared model is ensured in the generated enabledModels scope so a fresh session starts on it (swarm-8loqx)

- **Date:** 2026-12-16
- **Problem:** pi-profile wrote a profile's declared model only as `defaultProvider`/`defaultModel` in the generated instance settings, inheriting `enabledModels` verbatim. Pi's fresh-session branch takes the settings default only when it is inside the resolved scope; otherwise the first scoped model wins silently. Measured 2026-12-16: 36/53 Dec-16 sessions started Xiaomi-first because the inherited scope's first entry was `openrouter/xiaomi/mimo-v2.6-flash:nitro` and the Ember default was out of scope — every api-s* fresh spawn hit a 402 despite correct instance defaults.
- **Change:** `buildSelectionSettings` (settings-generator.ts) now ensures the declared `provider/id` is present in the generated `enabledModels` (prepended when absent), preserving the rest of the user's scope verbatim for in-session cycling; the user's own settings file is never written. Docs updated in `docs/model-selection.md` (scope section + evidence note). Resume behaviour from swarm-prmho is untouched.
- **Why this approach:** the scope is the only fresh-launch lever Pi consults before the settings default, so the declared model must be in it for the declaration to take effect. Rejected: replacing the user's `enabledModels` (breaks their cycling scope); spawn-argv-only pinning in spawn-lane (leaves hand-launched pil lanes on the same fallback — the fleet spawns both ways, so both layers pin).
- **Tested:** RED first — new settings-generator test failed (`expected [...] to include 'openai/gpt-5.4'`). GREEN after: settings-generator-selection 77/77, launcher-spawn 7/7. `tsc --noEmit` shows only the pre-existing `@earendil-works/pi-ai/compat` fixture error; `resource-selection-docs` shows only the pre-existing ADR-0020 link failure (both red at base).
- **If reverted:** a fresh session whose inherited `enabledModels` scope excludes the declared model silently starts on the first scoped model again, and profile pin edits do not converge fresh lanes.


### 2026-12-16 — ChatGPT-settled worker profile in the repo; live leader and ask profiles edited on the machine (swarm-g161p)

- **Date:** 2026-12-16
- **Problem:** The live leader, worker and ask profiles named Ember models. A Droid worker resolved to Ember because its profile had no `droid` key.
- **Change:** `.pi/profiles/worker.json` is the repo copy: codex-lb `gpt-6.1-terra` high, `droid: claude-haiku-5-5`. On the machine, `~/.pi-profile-switch/profiles/{leader,worker,ask}.json` were edited (backups suffixed `.bak-g161p-20261216T203008Z`): leader `gpt-6.3-astra` medium, worker `gpt-6.1-terra` high, ask `gpt-6.1-terra` medium, all with droid `claude-haiku-5-5`. The leader and ask profiles are not tracked in this repo (follow-up swarm-m72zp).
- **Why this approach:** A profile decides the model a fresh lane launches with, so the live files must match the decision. Rejected: change only the repo copy, which leaves live lanes on Ember until someone copies it.
- **Tested:** `droid-lane --profile leader` and `--profile worker --print-argv` against the live catalog give `claude-haiku-5-5` with `modelSource: profile`. The post-deploy `pi --list-models codex-lb` check is still pending.
- **If reverted:** Restore the three backups; leader and worker lanes launch on the Ember profiles again.

### 2026-12-17 — the vendored copy reaches upstream, so the installed launcher is the published one (swarm-wsf6x)

- **Date:** 2026-12-17
- **Problem:** this tree's `.gitrepo` pinned `7ec8e972` while the launcher installed at `~/.local/share/yellowstone/pi-profile-switch` declared `d3bf63ba` — `test/verify-launcher-pin.sh` red on the mismatch. The pin had moved on 2026-12-16 (a `git subrepo push` in this tree) with no install following it. The installed bytes had drifted too: they were this tree's vendored content rather than `d3bf63ba`, because `src/profile-composition.ts` had been hand-patched into the prefix. So the launcher a lane started was neither the pinned commit nor any commit.
- **Change:** published this tree's pending component commits upstream (the upstream head now carries the role carry above) and installed that published head at the prefix, so the installed commit, the recorded pin, and the published bytes are one thing. No source change here: the content published is what this tree already carried.
- **Why this approach:** the pin names a commit in the upstream remote, so it can only be installed if that commit exists there — and upstream `7ec8e972` predates the role carry, so installing it would have dropped the carry (measured: a fresh install of `7ec8e972` resolves the `/home/bitnom/.overlord` project half to no mode at all, where the live launcher resolved `leader`). Publishing first makes the vendored dir and the upstream head the same content, which is what the roundtrip gate requires anyway. Rejected: installing `7ec8e972` as-is (a green gate over a launcher that loses the role carry); rejected: hand-patching the prefix again (bytes no commit names).
- **Tested:** `scripts/launcher-pin.sh` exits 0 (installed commit equals the pin); `test/verify-launcher-pin.sh` green; `test/verify-subrepo-roundtrip.sh` 21/21 with this subrepo at the published head; the published head verified by filtered `(mode, blob, path)` diff to equal this tree's vendored dir, and the installed prefix's files verified blob-for-blob against that commit. Live: `pi-profile --version` exits 0 (`1.10.0`) and the launcher resolves the overlord project half to `mode: "leader"`, so the carry above survived the redeploy.
- **If reverted:** the installed launcher declares a commit this tree does not pin, or carries bytes no commit names, and every lane started from the prefix runs code that the pin cannot vouch for.
