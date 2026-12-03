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
