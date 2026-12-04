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
