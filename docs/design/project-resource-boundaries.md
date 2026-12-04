# Project-resource boundaries: what can actually be enforced, and by what

Status: design + measured evidence. Follow-up to FT54 (project profile `append` composition) and
bead `swarm-c0l.12`. Not an implementation: no runtime, schema, or profile-vocabulary change is
proposed here, and nothing in this document authorises a live launch change.

Measured against **Pi 1.8.0** at `/home/bitnom/.local/lib/pi-apothic-de24ae356/node/node_modules/@earendil-works/pi-coding-agent`,
kernel `7.2.12-1-liquorix-amd64`, cgroup v2 (`cpuset cpu io memory hugetlb pids rdma misc dmem`),
bubblewrap 0.12.0, rootless Docker 29.9.2, unprivileged user namespaces enabled.
Every claim below names the measurement that establishes it, and every measurement is reproducible
by running `node scripts/verify-project-resource-boundaries.mjs` (20 assertions, 0 skipped on this host).

## 1. The question behind the bead

FT54's N7 limitation is a statement about *composition*: a project profile may add to what a global
profile already allows, and may not remove project-scope resources. The follow-up question is not
"can composition narrow project scope" (no, and that is recorded), but the wider one:

> Which boundaries over project-supplied resources can be **enforced** today, by which mechanism,
> and which cannot be enforced at all?

The distinction matters because three different things call themselves "the boundary":

1. **Profile vocabulary** — the generated settings a profile writes (`skills`, `extensions`,
   `mcp_tools`, `tools`, instructions). Global scope only.
2. **Pi-native launch flags** — process-start switches a launcher controls (`--no-skills`,
   `--no-extensions`, `--no-context-files`, `--no-mcp`, `--skill`, `-e`, `--approve`/`--no-approve`).
3. **Operating-system controls** — mount/pid/net namespaces, cgroup v2, rlimits, containers.

Only (2) and (3) can enforce anything about the project scope. (1) cannot, and this document
measures precisely where it stops.

## 2. Channels through which a project contributes to a session

| # | Channel | Project-trust gated? | Reachable from a profile's settings? |
|---|---|---|---|
| C1 | `.pi/settings.json` resource arrays (`skills`, `extensions`, `prompts`, `themes`, `packages`) | yes | no (different scope) |
| C2 | `.pi/skills/`, `.pi/extensions/`, `.pi/prompts/`, `.pi/themes/` (native discovery) | yes | no |
| C3 | project `.agents/skills/` in the working directory or an ancestor | yes | no |
| C4 | `.pi/SYSTEM.md`, `.pi/APPEND_SYSTEM.md` | yes | no |
| C5 | `.pi/mcp.json` servers | yes | no |
| C6 | `AGENTS.md` / `CLAUDE.md` context files | **no** (documented: "Context-file discovery does not require project trust") | no |
| C7 | extension code that runs after load, including `resources_discover` | yes (to load), then unrestricted | no |

C6 is the channel most often left out of "project profile boundary" discussions: an untrusted
project still steers the model through `AGENTS.md`, unless `--no-context-files` is passed.

## 3. The boundaries a bounded capability would have to hold

- **D1** — per-resource narrowing of project-scope skills (keep two of three, drop one).
- **D2** — per-resource narrowing of project-scope extensions.
- **D3** — prevent the project from *widening*: settings arrays pointing outside `.pi`, project
  `packages`, project prompts/themes.
- **D4** — all-or-nothing suppression of the project scope at launch.
- **D5** — in-session suppression: switching to a narrower profile retracts project resources in
  the running session, without a restart.
- **D6** — resource-list integrity: the set the profile declares is the set the session can see,
  including after allowed extensions have run.
- **D7** — capability isolation: what project-supplied code can *do* (filesystem reach, network,
  CPU, memory, process creation).
- **D8** — suppression of the non-resource channels (context files, MCP, system-prompt files).

## 4. Measurements

Each row is an assertion in `scripts/verify-project-resource-boundaries.mjs`; the id is stable and
the script re-asserts these exact outcomes.

### 4.1 Profile-side vocabulary (settings arrays)

| id | setup | measured | verdict |
|---|---|---|---|
| P1 | agent settings `skills: ["skills", "!**/user-drop/**"]` | `user-drop` removed, `user-keep` kept | grammar works at agent scope |
| P2 | same grammar targeting `proj-drop` | `proj-drop` **still present** | cannot reach project scope |
| P3 | agent settings `skills: ["skills", "-/abs/.pi/skills/proj-drop"]` | `proj-drop` **still present** | exact force-exclusion cannot reach project scope either |
| P4 | agent settings `extensions: ["-/abs/.pi/extensions/proj-ext.js"]` | `proj-ext.js` **still loaded** | same for extensions |
| P5 | project `.pi/settings.json` with `skills: ["!**/proj-drop/**"]` | `proj-drop` removed | the *project* may restrict its own scope |
| P6 | project `.pi/settings.json` with `skills: ["$HOME/extra-skills"]` | `extra-added` appears | a project can widen from outside `.pi/skills` |

Representative output (P2/P3):

```
1 baseline: proj-drop, proj-keep, user-keep, user-drop, agents-alpha
2 agent !**/user-drop/**     -> agents-alpha, agents-beta, proj-drop, user-keep      (user-drop gone)
4 agent !**/proj-drop/**     -> agents-alpha, agents-beta, proj-drop, proj-keep, ...  (proj-drop stays)
5 agent -/abs/.pi/skills/proj-drop -> agents-alpha, agents-beta, proj-drop, ...       (proj-drop stays)
```

The mechanism is visible in the runtime, not inferred: `DefaultResourceLoader.updateSkillsFromPaths`
is handed only the paths the settings resolved (`dist/core/resource-loader.js`), while project
`.pi/skills` entries arrive through native discovery of `CONFIG_DIR_NAME/skills` under the working
directory (`dist/core/skills.js`, `loadSkills(..., includeDefaults)`). Exclusions are applied by
`applyPatterns` to the *settings-resolved* set, so a path that never entered that set cannot be
removed by a pattern in it.

### 4.2 Pi-native launch flags (supervisor levers)

| id | launch | measured | verdict |
|---|---|---|---|
| P7 | `projectTrusted: false` (what `--no-approve` produces) | project skills and extensions both absent | enforceable, all-or-nothing |
| P8 | `--no-skills` with settings `skills: ["skills"]` | **zero** skills — agent-dir, `~/.agents/skills`, and settings arrays all gone | enforceable; settings arrays become inert |
| P9 | `--no-skills --skill <agent skill path>` | exactly `user-keep` | declared-only is achievable |
| P10 | `--no-extensions -e <agent extension>` | exactly `user-ext.js`; `proj-ext.js` gone | declared-only is achievable |
| P11 | project `AGENTS.md` | loaded by default; empty under `--no-context-files` | D8 enforceable |
| P15 | after load, `extendResources({skillPaths:[…]})` | skill appears; no `removeResources`/`removeSkill` API exists | additions possible after load, removals impossible |

CLI flag text measured from `dist/cli/args.js`:

```
--no-extensions, -ne   Disable extension discovery and built-in extensions (explicit -e paths still work)
--no-skills, -ns       Disable skills discovery and loading
--no-mcp               Disable built-in MCP support: no servers connect and no MCP tools
--no-context-files     Disable AGENTS.md and CLAUDE.md discovery and loading
--no-prompt-templates, --no-themes   (same shape)
--approve / --no-approve   project-trust one-run override
```

`--no-mcp`, `--no-prompt-templates` and `--no-themes` are cited from the flag text, not measured here.

### 4.3 The trust gate is weaker than it reads

| id | condition | measured |
|---|---|---|
| P12 | `defaultProjectTrust: "never"`, no stored decision | untrusted |
| P13 | `defaultProjectTrust: "never"`, **stored `trust.json` decision = trusted** | **trusted** |
| P14 | `--no-approve` with a stored trusted decision and `defaultProjectTrust: "always"` | **untrusted** |

P13 corrects ADR-0005's unqualified sentence ("can be fully suppressed by `defaultProjectTrust:
"never"`"): a stored decision wins, so a settings value is not a gate. Only the one-run
`--no-approve` override is decisive, and it must be re-applied on every launch. Note also that
`resolveProjectTrusted` consults an extension's `project_trust` handler *before* the stored decision,
so an allowed extension can answer "trusted" for a project — another reason a trust.json state is
not a boundary.

### 4.4 Operating-system controls

| id | mechanism | measured |
|---|---|---|
| E1 | cgroup v2 `MemoryMax=96M` via `systemd-run --user --scope` | `memory.max=100663296`; a 400 MiB touched allocation was `Killed`; `memory.events: oom 1 oom_kill 1` |
| E2 | `RLIMIT_AS` soft+hard 128 MiB, inherited | child's `ulimit -v unlimited` → `Operation not permitted`; python `bytearray(300 MiB)` → `MemoryError` |
| E3 | mount namespace: `bwrap --dev-bind / / --tmpfs .pi/skills --tmpfs .pi/extensions` | Pi's own discovery finds none of `proj-drop` / `proj-ext.js` |
| E4 | network namespace `unshare -rn` | `curl` → `NET_BLOCKED` (no DNS, no route) |
| E5 | pid namespace `unshare -rpf --mount-proc` | host 1126 pids visible as 4 |

Available on this host but not exercised end-to-end: rootless Docker 29.9.2 (`apparmor`, `seccomp`,
`cgroupns`), Landlock compiled in (`CONFIG_SECURITY_LANDLOCK=y`) with no userspace tool present to
apply it, and seccomp present as a kernel feature with no profile applied to the Pi process
(`Seccomp: 0`).

## 5. Enforceability matrix

"Supervisor" means a separate process that starts Pi — the existing launcher shape — not a profile.

| boundary | profile vocabulary | pi-native flags | OS supervisor | verdict |
|---|---|---|---|---|
| D1 per-resource project narrowing | no (P2, P3) | no | **yes**, by building the filesystem view (E3: only the allowed entries bound into `.pi/skills`) | enforceable only with a supervisor-constructed view |
| D2 per-resource extension narrowing | no (P4) | no | **yes**, same mechanism | same |
| D3 block project widening | no (P6) | no | **yes**, hide or sanitise `.pi/settings.json` (`--tmpfs .pi`) | supervisor only |
| D4 all-or-nothing project suppression | partially (nothing applied) | **yes** (P7/P8/P10/P11) | yes | enforceable at launch |
| D5 in-session suppression | no | no | no | **not enforceable** |
| D6 declared set == visible set | no | no (P15) | only by capability isolation | **not enforceable as a set property** |
| D7 capability isolation | no | no | **yes** (E1, E2, E3, E4, E5; container) | enforceable |
| D8 context files / MCP / system prompt | no | **yes** (P11, `--no-mcp`) | yes | enforceable at launch |

## 6. Explicit "not enforceable" list

Named as such, because describing any of these as enforced would be false:

1. **A profile cannot exclude an individual project skill or extension.** Measured P2, P3, P4. The
   exclusion grammar operates on the settings-resolved set, and project discovery never enters it.
2. **A profile cannot stop a project from adding resources.** Measured P6. The project's own
   `.pi/settings.json` widens the set independently of any profile allowlist.
3. **Nothing can retract a project resource in a running session.** Measured P15 (no removal API)
   and `SettingsManager.projectTrusted` is fixed per process/cwd (ADR-0011). A profile switch after
   start cannot narrow project scope.
4. **"The visible set equals the declared set" is not enforceable**, even in declared-only launch
   mode: an allowed extension can add skills at runtime (P15) and extension code is otherwise
   unconstrained in-process (`docs/security.md`: extensions run with the permissions of the Pi
   process).
5. **`defaultProjectTrust: "never"` is not a gate.** Measured P13: a stored `trust.json` decision
   overrides it. Only a one-run `--no-approve` (P14) is decisive, and only if re-applied each launch.
6. **Per-resource project narrowing is not reachable from any Pi setting or flag.** It is a
   filesystem question; it requires a mount namespace or a sanitised copy of the project.
7. **A profile cannot prevent `AGENTS.md` from being read.** C6 is not trust-gated; only
   `--no-context-files` removes it (P11).

Two things that are *not* gaps, so they should not be listed as ones: a trusted project may exclude
its own skills (P5 — that is scope-local grammar working as designed), and the project trust gate
does suppress project scope wholesale (P7).

## 7. Recommendation

**R1. No enforcement claim may cite a profile.** The profile's contribution is a *selection over
user scope*; project scope is Pi's, and this measurement confirms ADR-0011 with per-case evidence.
Status output that describes a profile as "restricting project resources" is wrong and should say
"project scope is uncontrolled" instead, with the reason.

**R2. If a bounded "declared-only" capability is wanted, it belongs in the launcher, not the
profile.** The smallest composition that is actually enforceable today:

- pi-native: `--no-skills --no-extensions --no-context-files --no-mcp`, then one `--skill <path>`
  per selected user-scope skill and one `-e <path>` per selected extension, plus `--no-approve`.
  P8–P11 and P14 are the measurements. Consequence to accept explicitly: this makes the profile's
  generated `skills`/`extensions` arrays inert (P8), so the launcher must translate its selected set
  into `--skill`/`-e` arguments; it already computes that set.
- per-resource project narrowing (D1/D2) and widening prevention (D3): construct the view. Bind only
  the permitted `.pi` entries into place, or mount a tmpfs over `.pi` — E3 shows Pi's discovery then
  finds nothing. This must be a mount namespace or a sanitised copy; no Pi setting does it.
- capability limits (D7): run the entire Pi process in a cgroup v2 scope (`MemoryMax`, `TasksMax`,
  `CPUQuota` — E1), keep an `RLIMIT_AS` hard limit as defence in depth (E2), and drop the network
  namespace when the task does not need it (E4). A rootless container is the coarser version of the
  same boundary. This is the only boundary that constrains what project-supplied *code* does.

**R3. Do not overclaim what declared-only buys.** It controls *discovery*, not *capability*: an
allowed extension still runs in-process with the user's permissions, and can still add resources
(P15). Claims should distinguish "declared-only discovery" from "isolated execution" — only the
second has an OS boundary behind it.

**R4. Keep this as a design.** Implementing the supervisor is a separate, authorised piece of work
with its own review; this bead records that the profile cannot enforce these boundaries and names
what could.

## 8. What would change the verdict

If a future Pi adds any one of these, the matrix above must be re-measured and this document
amended rather than extended by argument:

- an exclusion entry that applies across scopes (project discovery filtered by global settings);
- a non-interactive `project resources: none | declared-only` launch mode that composes with the
  settings arrays rather than overriding them;
- an in-session removal API for discovered resources (the counterpart of `extendResources`);
- a per-resource trust decision, rather than the current per-project, per-process one.

`scripts/verify-project-resource-boundaries.mjs` is written to fail when the first three change
behaviour, so the design cannot silently outlive its evidence.

## 9. Corrections this measurement forces on existing records

- **ADR-0005** (line 12): "Project-level auto-discovery can be fully suppressed by
  `defaultProjectTrust: "never"`" is true only while no decision is stored for the directory. A
  stored `trust.json` entry overrides it (P13). Amendment appended to that ADR, not a rewrite.
- **ADR-0011** stands as written; this document supplies the per-case measurements it argued from
  (`!`-glob and exact `-<path>` both fail against project scope; no in-session removal API).

## 10. Reproduction

```bash
cd src/pi-extensions/pi-profile-switch
node scripts/verify-project-resource-boundaries.mjs            # 20 passed, 0 failed, 0 skipped
node scripts/verify-project-resource-boundaries.mjs --verbose  # prints every measured value
```

The script redirects `HOME` to a temporary fixture before importing the runtime, so the operator's
`~/.agents/skills` never enters the measurement. Environment measurements (cgroup, rlimit,
namespaces) report `SKIP` with a reason on a host that lacks the mechanism; they are never counted
as passes.
