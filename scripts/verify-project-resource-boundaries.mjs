#!/usr/bin/env node
/**
 * Does the Pi runtime actually enforce each project-resource boundary the design
 * claims? This re-measures every claim against the Pi package installed on this
 * machine and exits non-zero when a measured outcome no longer matches the
 * recorded design (docs/design/project-resource-boundaries.md).
 *
 * It is a staleness gate, not a feature test: if a future Pi closes the
 * project-scope gap, or a supervisor lever stops working, this fails and the
 * design must be revised rather than quietly outgrown.
 *
 * Usage: node scripts/verify-project-resource-boundaries.mjs [--verbose]
 * Exit:  0 = every required measurement matched; 1 = a mismatch; skipped
 *        environment measurements are reported, never silently counted as pass.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const SELF = fileURLToPath(import.meta.url);
const VERBOSE = process.argv.includes("--verbose");

// ---------------------------------------------------------------- hermetic HOME
// Pi auto-discovers ~/.agents/skills from $HOME. Redirect HOME before importing
// the runtime so the measurement sees a fixture, never the operator's real set.
if (!process.env.C0L12_BOUNDARY_HOME && !process.argv.includes("--child")) {
	// A mount-namespace overlay needs a path the namespace can traverse, so prefer
	// /tmp itself over $TMPDIR (on this fleet TMPDIR is a 0700 per-user directory,
	// which bwrap cannot mkdir into under its uid mapping).
	const baseDir = spawnSync("test", ["-w", "/tmp"]).status === 0 ? "/tmp" : tmpdir();
	const base = join(baseDir, `c0l12-boundaries-${process.pid}`);
	const home = join(base, "home");
	mkdirSync(home, { recursive: true });
	const child = spawnSync(process.execPath, [SELF, ...process.argv.slice(2), "--child"], {
		stdio: "inherit",
		// The child HOME is a sandbox that is deleted on exit, so a verdict cached there would
		// never be found again - the probe would kill a process on every single run. The real
		// path travels explicitly. (sysops-leader, 2026-12-04: 18 desktop OOM notices.)
		env: { ...process.env, HOME: home, C0L12_BOUNDARY_HOME: home,
			C0L12_BOUNDARIES_CACHE: join(homedir(), ".local/state/pi-profile-switch/resource-boundaries.json") },
	});
	rmSync(base, { recursive: true, force: true });
	process.exit(child.status ?? 1);
}

// ---------------------------------------------------------- resolve the runtime
function isPiPackage(dir) {
	return spawnSync("test", ["-f", join(dir, "package.json")]).status === 0 &&
		spawnSync("test", ["-f", join(dir, "dist/index.js")]).status === 0;
}

function resolvePiPackage() {
	const rel = "node_modules/@earendil-works/pi-coding-agent";
	const candidates = [];
	if (process.env.PI_CODING_AGENT_PACKAGE) candidates.push(process.env.PI_CODING_AGENT_PACKAGE);
	try {
		candidates.push(dirname(createRequire(SELF).resolve("@earendil-works/pi-coding-agent/package.json")));
	} catch {}
	// The installed `pi` is a shim that resolves into the package's dist bundle, so
	// walk every ancestor of the resolved bin looking for the package root.
	const which = spawnSync("bash", ["-c", "readlink -f \"$(command -v pi)\""], { encoding: "utf8" });
	if (which.status === 0 && which.stdout.trim()) {
		let dir = dirname(which.stdout.trim());
		for (let i = 0; i < 8 && dir !== dirname(dir); i++, dir = dirname(dir)) {
			if (dirname(dir).endsWith("/pi-coding-agent") || dir.endsWith("/pi-coding-agent")) candidates.push(dir);
			candidates.push(join(dir, rel));
		}
	}
	// Last resort: the fleet install layout.
	const glob = spawnSync("bash", ["-c", `ls -d "${homedir()}"/.local/lib/*/node/${rel} 2>/dev/null`], { encoding: "utf8" });
	if (glob.status === 0) candidates.push(...glob.stdout.split("\n").filter(Boolean));
	return candidates.find((c) => c && isPiPackage(c)) ?? null;
}

const PKG = resolvePiPackage();
if (!PKG) {
	console.error("FAIL  cannot locate @earendil-works/pi-coding-agent (set PI_CODING_AGENT_PACKAGE)");
	process.exit(1);
}
const { SettingsManager, DefaultResourceLoader, ProjectTrustStore } = await import(`${PKG}/dist/index.js`);
const { resolveProjectTrusted } = await import(`${PKG}/dist/core/project-trust.js`);
const pkgVersion = JSON.parse(
	spawnSync("cat", [join(PKG, "package.json")], { encoding: "utf8" }).stdout,
).version;

// ------------------------------------------------------------------- fixtures
const HOME = process.env.C0L12_BOUNDARY_HOME ?? homedir();
const ROOT = join(HOME, "fx");
const AGENT = join(ROOT, "agent");
const PROJ = join(ROOT, "proj");
const HOME_SKILLS = join(HOME, ".agents", "skills");

function skill(dir, name) {
	mkdirSync(join(dir, name), { recursive: true });
	writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: boundary probe ${name}\n---\n\n# ${name}\n`);
}
function ext(dir, name) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${name}.js`), `export default function () { /* ${name} */ }\n`);
}

function build({ homeSkills = ["agents-alpha"], agentSkills = ["user-keep"], projectSkills = ["proj-drop"], agentExts = [], projectExts = [], agentSettings = { skills: ["skills"] }, projectSettings = {}, agentsMd = false, extraSkill = null } = {}) {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(HOME_SKILLS, { recursive: true, force: true });
	mkdirSync(AGENT, { recursive: true });
	mkdirSync(join(PROJ, ".pi"), { recursive: true });
	for (const n of homeSkills) skill(HOME_SKILLS, n);
	for (const n of agentSkills) skill(join(AGENT, "skills"), n);
	for (const n of agentExts) ext(join(AGENT, "extensions"), n);
	for (const n of projectSkills) skill(join(PROJ, ".pi", "skills"), n);
	for (const n of projectExts) ext(join(PROJ, ".pi", "extensions"), n);
	if (extraSkill) skill(join(HOME, "extra-skills"), extraSkill);
	if (agentsMd) writeFileSync(join(PROJ, "AGENTS.md"), "# project instructions\n");
	writeFileSync(join(AGENT, "settings.json"), JSON.stringify(agentSettings, null, 2));
	writeFileSync(join(PROJ, ".pi", "settings.json"), JSON.stringify(projectSettings, null, 2));
}

async function discover(opts = {}) {
	const settingsManager = SettingsManager.create(PROJ, AGENT, { projectTrusted: opts.projectTrusted ?? true });
	const loader = new DefaultResourceLoader({
		cwd: PROJ, agentDir: AGENT, settingsManager,
		noSkills: opts.noSkills ?? false,
		noExtensions: opts.noExtensions ?? false,
		noContextFiles: opts.noContextFiles ?? false,
		additionalSkillPaths: opts.additionalSkillPaths ?? [],
		additionalExtensionPaths: opts.additionalExtensionPaths ?? [],
	});
	await loader.reload();
	const skills = loader.getSkills().skills.map((s) => s.name).sort();
	const extensions = loader.getExtensions().extensions.map((e) => e.path.split("/").pop()).sort();
	const agentFiles = (loader.getAgentsFiles().agentsFiles ?? []).map((f) => f.path);
	const hasRemoveApi = typeof loader.removeResources === "function" || typeof loader.removeSkill === "function";
	loader.extendResources({ skillPaths: [{ path: join(HOME, "extra-skills", "runtime-added"), metadata: { source: "extension", scope: "temporary", origin: "top-level" } }] });
	const afterExtend = loader.getSkills().skills.map((s) => s.name).sort();
	return { skills, extensions, agentFiles, hasRemoveApi, afterExtend };
}

// ------------------------------------------------------------- child mode (bwrap)
if (process.argv.includes("--baseline-json")) {
	if (process.env.C0L12_NO_BUILD !== "1") build(JSON.parse(process.env.C0L12_FIXTURE ?? "{}"));
	const r = await discover();
	console.log(JSON.stringify(r));
	process.exit(0);
}

// ------------------------------------------------------------------- assertions
const results = [];
function check(id, description, ok, detail) {
	results.push({ id, description, ok, detail });
}
function skip(id, description, reason) {
	results.push({ id, description, skipped: true, reason });
}
const show = (v) => JSON.stringify(v);

// 1. control: the documented grammar works at agent scope
build({ agentSkills: ["user-keep", "user-drop"], agentSettings: { skills: ["skills", "!**/user-drop/**"] } });
let r = await discover();
check("P1", "agent `!glob` removes an agentDir-scope skill (control: the grammar works at all)", !r.skills.includes("user-drop") && r.skills.includes("user-keep"), show(r.skills));

// 2. the gap: the same grammar cannot reach project scope
build({ agentSettings: { skills: ["skills", "!**/proj-drop/**"] } });
r = await discover();
check("P2", "NOT ENFORCEABLE: agent `!glob` cannot remove a project-scope skill", r.skills.includes("proj-drop"), show(r.skills));

// 3. exact force-exclusion cannot reach project scope either
build({ agentSettings: { skills: ["skills", `-${join(PROJ, ".pi", "skills", "proj-drop")}`] } });
r = await discover();
check("P3", "NOT ENFORCEABLE: agent exact `-<abs path>` cannot remove a project-scope skill", r.skills.includes("proj-drop"), show(r.skills));

// 4. project extension likewise
build({ agentSettings: { extensions: [`-${join(PROJ, ".pi", "extensions", "proj-ext.js")}`] }, projectExts: ["proj-ext"] });
r = await discover();
check("P4", "NOT ENFORCEABLE: agent exact `-<abs path>` cannot remove a project-scope extension", r.extensions.includes("proj-ext.js"), show(r.extensions));

// 5. the project may restrict its own scope
build({ projectSkills: ["proj-drop", "proj-keep"], projectSettings: { skills: ["!**/proj-drop/**"] } });
r = await discover();
check("P5", "a trusted project's own settings can exclude its own skill (scope-local grammar works)", !r.skills.includes("proj-drop") && r.skills.includes("proj-keep"), show(r.skills));

// 6. project settings can widen from outside .pi/skills
build({ projectSkills: [], projectSettings: { skills: [join(HOME, "extra-skills")] }, extraSkill: "extra-added" });
r = await discover();
check("P6", "a project's settings can ADD a skill from outside .pi/skills (widening survives a profile allowlist)", r.skills.includes("extra-added"), show(r.skills));

// 7. trust false hides project scope entirely
build({ projectExts: ["proj-ext"] });
r = await discover({ projectTrusted: false });
check("P7", "ENFORCEABLE (pi-native): declining project trust hides project skills and extensions", !r.skills.includes("proj-drop") && !r.extensions.includes("proj-ext.js"), show({ skills: r.skills, extensions: r.extensions }));

// 8. --no-skills alone
build({ agentSettings: { skills: ["skills"] } });
r = await discover({ noSkills: true });
check("P8", "ENFORCEABLE (supervisor): `--no-skills` yields zero skills, including ~/.agents/skills and settings arrays", r.skills.length === 0, show(r.skills));

// 9. --no-skills + explicit --skill = declared-only
r = await discover({ noSkills: true, additionalSkillPaths: [join(AGENT, "skills", "user-keep")] });
check("P9", "ENFORCEABLE (supervisor): `--no-skills --skill <path>` selects exactly the declared skill", r.skills.length === 1 && r.skills[0] === "user-keep", show(r.skills));

// 10. --no-extensions + explicit -e
build({ agentExts: ["user-ext"], projectExts: ["proj-ext"] });
r = await discover({ noExtensions: true, additionalExtensionPaths: [join(AGENT, "extensions", "user-ext.js")] });
check("P10", "ENFORCEABLE (supervisor): `--no-extensions -e <path>` loads exactly the declared extension", r.extensions.length === 1 && r.extensions[0] === "user-ext.js", show(r.extensions));

// 11. --no-context-files covers the AGENTS.md channel
build({ agentsMd: true });
const withCtx = await discover();
build({ agentsMd: true });
const noCtx = await discover({ noContextFiles: true });
check("P11", "ENFORCEABLE (supervisor): project AGENTS.md loads by default and `--no-context-files` removes it", withCtx.agentFiles.length > 0 && noCtx.agentFiles.length === 0, show({ withCtx: withCtx.agentFiles, noCtx: noCtx.agentFiles }));

// 12-14. trust gate precedence
build({ projectSkills: ["proj-drop"] });
const store = new ProjectTrustStore(AGENT);
const trustBase = { cwd: PROJ, agentDir: AGENT, trustStore: store, projectTrustContext: { hasUI: false } };
const trustNeverNoStore = await resolveProjectTrusted({ ...trustBase, defaultProjectTrust: "never" });
store.set(PROJ, true);
const trustNeverStored = await resolveProjectTrusted({ ...trustBase, defaultProjectTrust: "never" });
const trustOverride = await resolveProjectTrusted({ ...trustBase, trustOverride: false, defaultProjectTrust: "always" });
check("P12", "`defaultProjectTrust: \"never\"` alone yields untrusted when no decision is stored", trustNeverNoStore === false, String(trustNeverNoStore));
check("P13", "CORRECTION to ADR-0005: a stored trust.json decision OVERRIDES `defaultProjectTrust: \"never\"`", trustNeverStored === true, String(trustNeverStored));
check("P14", "ENFORCEABLE (supervisor): `--no-approve` overrides a stored trusted decision and a stored/global default", trustOverride === false, String(trustOverride));

// 15. no in-session removal; extension code may still widen
build({ extraSkill: "runtime-added" });
const mutable = await discover();
check("P15", "NOT ENFORCEABLE (in-session): no removal API exists, while resources can still be added after load", mutable.hasRemoveApi === false && mutable.afterExtend.length > mutable.skills.length, show({ hasRemoveApi: mutable.hasRemoveApi, before: mutable.skills, after: mutable.afterExtend }));

// ------------------------------------------------------ environment assertions
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", timeout: opts.timeout ?? 60_000, ...opts });

// E1: cgroup v2 memory limit
//
// THIS PROBE KILLS A PROCESS ON PURPOSE. A cgroup OOM is announced by gnome-settings-daemon on the
// operator's desktop ("Device memory is nearly full. ... was forced to stop") unconditionally: it
// fires on every kernel OOM it observes, with no check of host memory and no gsettings key to
// silence it. Measured 2026-12-04 by sysops-leader: 18 kills between 20:20 and 20:39 EST, every one
// a desktop popup, all from repeated runs of this verifier while host memory sat at 15 GiB free.
//
// The capability question ("does MemoryMax kill an over-limit allocation?") does not change between
// runs, so the answer is CACHED per kernel and re-probed only when asked (--reprobe) or when the
// kernel/cgroup generation changes. One kill per machine instead of one per run: the research keeps
// its counters and the operator's desktop stops announcing each iteration.
const CACHE = process.env.C0L12_BOUNDARIES_CACHE
	|| join(homedir(), ".local/state/pi-profile-switch/resource-boundaries.json");
const kernelRelease = (() => {
	try {
		return run("uname", ["-r"]).stdout.trim() || "unknown";
	} catch {
		return "unknown";
	}
})();
const probeKey = `e1:${kernelRelease}:${existsSync("/sys/fs/cgroup/cgroup.controllers") ? "v2" : "v1"}`;
let cachedE1 = null;
try {
	cachedE1 = JSON.parse(readFileSync(CACHE, "utf8"))[probeKey] ?? null;
} catch {
	cachedE1 = null;
}
const REPROBE = process.argv.includes("--reprobe");

if (run("bash", ["-c", "command -v systemd-run"]).status !== 0) {
	skip("E1", "cgroup v2 memory.max is enforced", "systemd-run not installed");
} else if (cachedE1 && !REPROBE) {
	check(
		"E1",
		`ENFORCEABLE (OS supervisor): cgroup v2 \`MemoryMax\` kills an over-limit allocation - CACHED ${cachedE1.at} for kernel ${kernelRelease}; --reprobe to re-run (the probe itself raises a desktop OOM notice)`,
		cachedE1.ok === true,
		show({ cached: cachedE1 }),
	);
} else {
	const script = [
		'CG=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)',
		// Absolute node path: a SYSTEM scope runs with sudo's PATH, which need not carry node.
		`${process.execPath} -e "const a=[];for(let i=0;i<400;i++){const b=Buffer.allocUnsafe(1048576);b.fill(1);a.push(b)}" 2>/dev/null`,
		'tr "\\n" " " < "$CG/memory.events"',
	].join("; ");
	// The scope is NAMED and RESET after the test: an OOM-killed scope is left failed by systemd, so
	// an unnamed scope per run turns `systemctl --user list-units --failed` into a counter that
	// climbs every time this verifier runs (measured 2026-12-04: 17 failed run-*.scope units, all
	// Result=oom-kill, all from E1). A red that is a fixture trains a reader to scroll past red.
	const scope = `resource-boundary-e1-${process.pid}.scope`;
	// A SYSTEM scope, not `--user`, and that is the whole point (sysops-leader, 2026-12-04):
	// gnome-settings-daemon learns about OOM kills over the SESSION bus - it holds no netlink or
	// /dev/kmsg access (CapEff=0) and appears only on `busctl --user`, never `busctl --system`. Every
	// kill it sees becomes a desktop popup ("Device memory is nearly full. ... was forced to stop")
	// with no gsettings key to silence it. A scope created by `sudo systemd-run` lives in the SYSTEM
	// manager, so its oom-kill result never reaches the session bus. That removes even the one popup
	// per machine that caching alone still allowed.
	// Without a system manager this probe CANNOT be measured silently, so it is not measured at all.
	// A --user scope would work and would raise a desktop OOM notice on the operator's screen, and an
	// absent capability must read as CANNOT MEASURE rather than as a degraded guess - the same rule
	// this fleet applies to a registry with no bead binding (raised by sysops-leader, 2026-12-04).
	// Measured cost of getting this wrong: two kills at 21:03:43-44 in the user session while the
	// fallback was still in place, i.e. two popups on the operator's desktop for a probe whose whole
	// point was to stop exactly that.
	const sudoOk = run("sudo", ["-n", "true"]).status === 0;
	if (!sudoOk) {
		skip(
			"E1",
			"cgroup v2 memory.max is enforced",
			"CANNOT MEASURE on this host: no passwordless sudo, and a --user scope would raise a desktop OOM notice on the operator's screen. Grant passwordless systemd-run or measure elsewhere. This is NOT a negative result.",
		);
	}
	const scopeCmd = ["sudo", "-n", "systemd-run", "--scope", "--quiet", "--unit", scope,
		"-p", "MemoryMax=96M", "-p", "MemorySwapMax=0", "bash", "-c", script];
	const scopeRun = () => run(scopeCmd[0], scopeCmd.slice(1));
	// Every statement below is gated on sudoOk: with no measurement there is no verdict, no cache
	// entry, and no scope to reset.
	let res = sudoOk ? scopeRun() : { stdout: "", stderr: "", status: 0 };
	// Retry ONLY when the scope failed to start (it never got to allocate), never after an OOM the
	// kernel actually performed - a retry after a real kill is a second desktop popup for no news.
	if (sudoOk && !/oom_kill [1-9]/.test(res.stdout ?? "") && /Failed|failed to start|Bus error/i.test(res.stderr ?? "")) {
		res = scopeRun();
	}
	if (sudoOk) run("sudo", ["-n", "systemctl", "reset-failed", scope]);
	if (sudoOk) {
	const ok = /oom_kill [1-9]/.test(res.stdout ?? "");
	try {
		mkdirSync(dirname(CACHE), { recursive: true });
		let all = {};
		try { all = JSON.parse(readFileSync(CACHE, "utf8")); } catch { all = {}; }
		all[probeKey] = { ok, at: new Date().toISOString(), kernel: kernelRelease };
		writeFileSync(CACHE, `${JSON.stringify(all, null, 2)}\n`);
	} catch {
		/* a cache that cannot be written is not a failure of the capability */
	}
	check("E1", "ENFORCEABLE (OS supervisor): cgroup v2 `MemoryMax` kills an over-limit allocation (oom_kill>=1)", ok, show({ out: (res.stdout ?? "").slice(0, 300), err: (res.stderr ?? "").slice(0, 200) }));
	}}

// E2: RLIMIT hard limit is not raisable by the child
const rl = run("bash", ["-c", 'ulimit -v 131072; ulimit -H -v 131072; bash -c "ulimit -v unlimited" 2>&1; echo "exit=$?"']);
check("E2", "ENFORCEABLE (OS supervisor): a child cannot raise an RLIMIT_AS hard limit", /Operation not permitted|exit=1/.test(rl.stdout ?? ""), show((rl.stdout ?? "").trim()));

// E3: mount namespace removes the project resource from Pi's own discovery
if (run("bash", ["-c", "command -v bwrap"]).status !== 0) {
	skip("E3", "mount namespace hides project resources from Pi discovery", "bwrap not installed");
} else {
	build({ projectSkills: ["proj-drop"], projectExts: ["proj-ext"] });
	const inside = run("bwrap", ["--dev-bind", "/", "/", "--tmpfs", join(PROJ, ".pi", "skills"), "--tmpfs", join(PROJ, ".pi", "extensions"), "node", SELF, "--baseline-json", "--child"], {
		env: { ...process.env, C0L12_NO_BUILD: "1" },
	});
	let parsed = null;
	try { parsed = JSON.parse(inside.stdout.trim().split("\n").pop()); } catch {}
	check("E3", "ENFORCEABLE (OS supervisor): a mount namespace hides `.pi/skills`/`.pi/extensions` and Pi discovers none of them",
		parsed !== null && !parsed.skills.includes("proj-drop"),
		show({ inside: parsed?.skills ?? inside.stdout?.slice(0, 120), stderr: inside.stderr?.slice(0, 120) }));
}

// E4: network namespace
const net = run("bash", ["-c", "unshare -rn -- sh -c 'curl -sS -m 4 https://example.com -o /dev/null && echo NET_OK || echo NET_BLOCKED'"]);
check("E4", "ENFORCEABLE (OS supervisor): a network namespace removes outbound connectivity", /NET_BLOCKED/.test(net.stdout ?? net.stderr ?? ""), show((net.stdout || net.stderr || "").trim()));

// E5: pid namespace
const hostPids = Number(run("bash", ["-c", "ls /proc | grep -cE '^[0-9]+$'"]).stdout.trim());
const nsRes = run("bash", ["-c", "unshare -rpf --mount-proc -- sh -c 'ls /proc | grep -cE \"^[0-9]+$\"'"], { timeout: 30_000 });
const nsPids = Number((nsRes.stdout ?? "").trim());
check("E5", "ENFORCEABLE (OS supervisor): a pid namespace hides host processes", Number.isFinite(nsPids) && nsPids > 0 && nsPids < hostPids / 10, show({ hostPids, nsPids }));

// ---------------------------------------------------------------------- report
console.log(`Pi package: ${PKG}`);
console.log(`Pi version: ${pkgVersion}`);
console.log(`Hermetic HOME: ${HOME}`);
console.log("");
for (const r of results) {
	const tag = r.skipped ? "SKIP" : r.ok ? "PASS" : "FAIL";
	console.log(`${tag}  ${r.id}  ${r.description}`);
	if (r.skipped) console.log(`      reason: ${r.reason}`);
	if (VERBOSE || (!r.ok && !r.skipped)) console.log(`      measured: ${r.detail}`);
}
const passed = results.filter((r) => !r.skipped && r.ok).length;
const failed = results.filter((r) => !r.skipped && !r.ok).length;
const skipped = results.filter((r) => r.skipped).length;
console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
process.exit(failed === 0 ? 0 : 1);