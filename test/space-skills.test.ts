import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { discoverExtensions, type DiscoveredExtensions } from "../src/extension-discovery.ts";
import type { ResolvedProfile } from "../src/profile-catalog.ts";
import { resolveProfile, type ActivationPlan } from "../src/profile-resolver.ts";
import { MANAGED_INSTANCE_FILES, writeRuntimeFiles } from "../src/settings-generator.ts";
import { buildSkillSelectionReport } from "../src/skill-selection-report.ts";
import { discoverSkills } from "../src/skill-registry.ts";
import { findSpaceRoot, spaceSkillDirsForCwd } from "../src/space-skills.ts";
import { createPiFixture, type PiFixture } from "./helpers/pi-fixture.ts";

let fixture: PiFixture;
let savedHome: string | undefined;

beforeEach(async () => {
	fixture = await createPiFixture();
	savedHome = process.env.HOME;
	process.env.HOME = fixture.root;
});

afterEach(async () => {
	process.env.HOME = savedHome;
	await rm(fixture.root, { recursive: true, force: true });
});

async function writeSkill(dir: string, name: string, description = `${name} skill`): Promise<string> {
	const skillDir = path.join(dir, name);
	await mkdir(skillDir, { recursive: true });
	const file = path.join(skillDir, "SKILL.md");
	await writeFile(file, `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`);
	return file;
}

/** A space root is the fleet's own marker: `.pi/launch.env`. */
async function makeSpace(name: string, skills: string[]): Promise<{ root: string; skillDir: string; files: Record<string, string> }> {
	const root = path.join(fixture.root, name);
	await mkdir(path.join(root, ".pi"), { recursive: true });
	await writeFile(path.join(root, ".pi", "launch.env"), "PI_MODE=leader PI_PROFILE=leader\n");
	await writeFile(path.join(root, "AGENTS.md"), "# fixture space\n");
	const skillDir = path.join(root, "skills");
	const files: Record<string, string> = {};
	for (const skill of skills) files[skill] = await writeSkill(skillDir, skill);
	return { root, skillDir, files };
}

async function addAgentSkill(name: string): Promise<string> {
	return writeSkill(path.join(fixture.agentDir, "skills"), name);
}

async function extensionsWith(): Promise<DiscoveredExtensions> {
	const dir = path.join(fixture.agentDir, "extensions");
	await mkdir(dir, { recursive: true });
	return discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
}

function profile(name: string, definition: ResolvedProfile["definition"]): ResolvedProfile {
	return { name, source: "global", definition };
}

function planFor(profileName: string, skills: ActivationPlan["skills"]): ActivationPlan {
	return {
		profile: profileName,
		source: "global",
		filter: "selection",
		skills,
		extensions: [],
		resourceSelection: { skills: true, extensions: true },
	};
}

describe("space-local skill roots (SWARM-9CTE)", () => {
	it("resolves the NEAREST space marker, like pil does", async () => {
		const outer = await makeSpace("outer-space", []);
		const inner = path.join(outer.root, "inner");
		await mkdir(path.join(inner, ".pi"), { recursive: true });
		await writeFile(path.join(inner, ".pi", "launch.env"), "PI_MODE=leader\n");
		await writeFile(path.join(inner, "AGENTS.md"), "# nested space\n");

		expect(findSpaceRoot(path.join(outer.root, "some", "nested", "cwd"))).toBe(outer.root);
		// A nested space in a worktree wins over its parent checkout.
		expect(findSpaceRoot(path.join(inner, "lane"))).toBe(inner);
	});

	it("does not treat a bare .pi/launch.env as a space without the shared AGENTS.md", async () => {
		const root = path.join(fixture.root, "not-a-space");
		await mkdir(path.join(root, ".pi"), { recursive: true });
		await writeFile(path.join(root, ".pi", "launch.env"), "PI_MODE=leader\n");
		expect(findSpaceRoot(path.join(root, "nested"))).toBeUndefined();
	});

	it("returns no root outside a marked space", async () => {
		expect(findSpaceRoot(fixture.cwd)).toBeUndefined();
		expect(spaceSkillDirsForCwd(fixture.cwd)).toEqual([]);
	});

	it("discovers the owning space's skills and NOT another space's, from the same profile", async () => {
		const spaceA = await makeSpace("space-a", ["probe-a"]);
		const spaceB = await makeSpace("space-b", ["probe-b"]);
		await addAgentSkill("fleet-only");

		const inA = await discoverSkills({ cwd: path.join(spaceA.root, "nested"), agentDir: fixture.agentDir });
		const inB = await discoverSkills({ cwd: path.join(spaceB.root, "nested"), agentDir: fixture.agentDir });

		const namesA = inA.map((skill) => skill.name).sort();
		const namesB = inB.map((skill) => skill.name).sort();
		expect(namesA).toEqual(["fleet-only", "probe-a"]);
		expect(namesB).toEqual(["fleet-only", "probe-b"]);

		const probeA = inA.find((skill) => skill.name === "probe-a");
		expect(probeA?.scope).toBe("space");
		expect(probeA?.filePath).toBe(spaceA.files["probe-a"]);
		expect(probeA?.spaceRoot).toBe(spaceA.root);
		expect(inA.some((skill) => skill.name === "probe-b")).toBe(false);
	});

	it("lets the space copy win a same-name fleet skill and records the shadowed path", async () => {
		const space = await makeSpace("space-c", ["shared"]);
		const fleetPath = await addAgentSkill("shared");

		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const shared = skills.find((skill) => skill.name === "shared");

		expect(shared?.scope).toBe("space");
		expect(shared?.filePath).toBe(space.files["shared"]);
		expect(shared?.shadowedFilePath).toBe(fleetPath);
	});

	it("auto-includes space skills in a declared profile without a profile edit", async () => {
		const space = await makeSpace("space-d", ["probe-d"]);
		await addAgentSkill("fleet-named");
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });

		const plan = await resolveProfile({
			profile: profile("leader", { skills: ["fleet-named"] }),
			skills,
			extensions: await extensionsWith(),
		});

		expect(plan.skills.map((skill) => skill.name).sort()).toEqual(["fleet-named", "probe-d"]);
		expect(plan.skills.find((skill) => skill.name === "probe-d")?.scope).toBe("space");
		// The allowlist still governs the fleet population: an unnamed fleet
		// skill stays out of the selection.
		const planWithoutProbe = await resolveProfile({
			profile: profile("leader", { skills: ["fleet-named"] }),
			skills: skills.filter((skill) => skill.name !== "probe-d"),
			extensions: await extensionsWith(),
		});
		expect(planWithoutProbe.skills.map((skill) => skill.name)).toEqual(["fleet-named"]);
	});

	it("positively enumerates the space path as an ALLOW and denies the shadowed fleet path", async () => {
		const space = await makeSpace("space-e", ["probe-e", "shared"]);
		const fleetPath = await addAgentSkill("shared");
		await addAgentSkill("fleet-denied");
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });

		const selected = skills.filter((skill) => skill.name !== "fleet-denied");
		const plan = planFor("leader", selected);
		const runtimeDir = path.join(fixture.root, "runtime");
		await mkdir(runtimeDir, { recursive: true });
		await writeRuntimeFiles(runtimeDir, plan, {
			agentDir: fixture.agentDir,
			discovery: { skills, packages: [], spaceRoot: space.root },
		});

		const settings = JSON.parse(await readFile(path.join(runtimeDir, "settings.json"), "utf8")) as { skills: string[] };
		// The array is JSON: elements are written as   "-/path"  with whitespace and
		// a quote before the dash. Parse, never grep — an anchored ^- reports zero.
		const allows = settings.skills.filter((entry) => !entry.startsWith("-"));
		const denials = settings.skills.filter((entry) => entry.startsWith("-"));

		// Assertion (b): the space's skills DIRECTORY is a live ALLOW, so a fresh
		// Pi re-scans it. A per-file allow would be a snapshot that cannot see a
		// skill added after generation (SWARM-5VSJ) — this assertion used to
		// require exactly that snapshot.
		expect(allows).toContain(space.skillDir);
		expect(allows).not.toContain(space.files["probe-e"]);
		for (const file of Object.values(space.files)) {
			expect(path.relative(space.skillDir, file).startsWith("..")).toBe(false);
		}
		expect(denials).not.toContain(`-${space.files["probe-e"]}`);

		// Positive controls: a known allow and a known denial are both counted.
		expect(allows.length).toBeGreaterThan(0);
		expect(denials).toContain(`-${fleetPath}`);
		expect(denials).toContain(`-${path.join(fixture.agentDir, "skills", "fleet-denied", "SKILL.md")}`);
	});

	it("accounts for every scanned skill and names each reason (scanned = surfaced + unsurfaced)", async () => {
		const space = await makeSpace("space-f", ["probe-f"]);
		await addAgentSkill("fleet-selected");
		await addAgentSkill("fleet-omitted");
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const plan = planFor("leader", skills.filter((skill) => skill.name !== "fleet-omitted"));

		const report = buildSkillSelectionReport({
			plan,
			skills,
			homeAgentsSkillsDir: path.join(fixture.root, ".agents", "skills"),
			spaceRoot: space.root,
		});

		expect(report.counts.scanned).toBe(3);
		expect(report.counts.surfaced).toBe(2);
		expect(report.counts.unsurfaced).toBe(1);
		expect(report.counts.surfaced + report.counts.unsurfaced).toBe(report.counts.scanned);
		expect(report.surfaced.find((entry) => entry.name === "probe-f")?.via).toBe("space-local");
		// Positive control for the omission: the known skipped skill is the one
		// named, with the profile-allowlist reason.
		expect(report.unsurfaced).toEqual([
			expect.objectContaining({ name: "fleet-omitted", reason: "not-in-profile-allowlist" }),
		]);
	});

	it("keeps the accounting out of the agent-dir mirror and never writes through a stale link", async () => {
		// A per-launch artifact adopted into the real agent dir would turn every
		// later instance's report into a symlink; writeRuntimeFiles must treat it
		// as managed and replace a stale link rather than following it.
		expect(MANAGED_INSTANCE_FILES.has("skill-selection.json")).toBe(true);
		const space = await makeSpace("space-h", ["probe-h"]);
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const plan = planFor("leader", skills);
		const runtimeDir = path.join(fixture.root, "runtime-h");
		await mkdir(runtimeDir, { recursive: true });
		const strayTarget = path.join(fixture.root, "stray-report.json");
		await writeFile(strayTarget, "{\"stray\":true}\n");
		await symlink(strayTarget, path.join(runtimeDir, "skill-selection.json"));

		await writeRuntimeFiles(runtimeDir, plan, {
			agentDir: fixture.agentDir,
			discovery: { skills, packages: [], spaceRoot: space.root },
		});

		expect(await readFile(strayTarget, "utf8")).toBe("{\"stray\":true}\n");
		const written = JSON.parse(await readFile(path.join(runtimeDir, "skill-selection.json"), "utf8")) as {
			spaceRoot: string;
		};
		expect(written.spaceRoot).toBe(space.root);
	});

	it("writes the full accounting to the instance and reads it back", async () => {
		const space = await makeSpace("space-g", ["probe-g"]);
		await addAgentSkill("fleet-g");
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const plan = planFor("leader", skills.filter((skill) => skill.name !== "fleet-g"));
		const runtimeDir = path.join(fixture.root, "runtime-g");
		await mkdir(runtimeDir, { recursive: true });

		await writeRuntimeFiles(runtimeDir, plan, {
			agentDir: fixture.agentDir,
			discovery: { skills, packages: [], spaceRoot: space.root },
		});

		const report = JSON.parse(await readFile(path.join(runtimeDir, "skill-selection.json"), "utf8")) as {
			counts: { scanned: number; surfaced: number; unsurfaced: number };
			spaceRoot: string;
			unsurfaced: Array<{ name: string; reason: string }>;
		};
		expect(report.counts.scanned).toBe(2);
		expect(report.counts.unsurfaced).toBe(1);
		expect(report.spaceRoot).toBe(space.root);
		expect(report.unsurfaced[0]?.name).toBe("fleet-g");
	});

	it("keeps the space root LIVE: a skill added after generation is inside the allowed root", async () => {
		const space = await makeSpace("space-live", ["probe-first"]);
		await addAgentSkill("fleet-live");
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const plan = planFor("leader", skills);
		const runtimeDir = path.join(fixture.root, "runtime-live");
		await mkdir(runtimeDir, { recursive: true });
		await writeRuntimeFiles(runtimeDir, plan, {
			agentDir: fixture.agentDir,
			discovery: { skills, packages: [], spaceRoot: space.root, spaceSkillsDir: space.skillDir },
		});
		const settings = JSON.parse(await readFile(path.join(runtimeDir, "settings.json"), "utf8")) as { skills: string[] };
		expect(settings.skills).toContain(space.skillDir);

		// Simulate an install into the live space AFTER this generation: nothing
		// regenerates, the skill is only on disk. The persisted allow must be a
		// ROOT covering it, which is the property the ephemeral Pi probe measures.
		// (A per-file allow is satisfied only by the snapshot taken at generation.)
		const lateFile = await writeSkill(space.skillDir, "probe-late");
		expect(settings.skills).not.toContain(lateFile);
		const covering = settings.skills.filter(
			(entry) => !entry.startsWith("-") && !path.relative(entry, lateFile).startsWith(".."),
		);
		expect(covering).toEqual([space.skillDir]);
	});

	it("does not deny a fleet path that is a symlink alias of the space path, and reports the collision", async () => {
		const space = await makeSpace("space-alias", ["alias-probe"]);
		await mkdir(path.join(fixture.agentDir, "skills"), { recursive: true });
		const alias = path.join(fixture.agentDir, "skills", "alias-probe");
		await symlink(path.dirname(space.files["alias-probe"]!), alias, "dir");

		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const plan = planFor("leader", skills);
		const runtimeDir = path.join(fixture.root, "runtime-alias");
		await mkdir(runtimeDir, { recursive: true });
		await writeRuntimeFiles(runtimeDir, plan, {
			agentDir: fixture.agentDir,
			discovery: { skills, packages: [], spaceRoot: space.root, spaceSkillsDir: space.skillDir },
		});
		const settings = JSON.parse(await readFile(path.join(runtimeDir, "settings.json"), "utf8")) as { skills: string[] };
		expect(settings.skills).toContain(space.skillDir);
		// The old behaviour emitted `-<alias>` here; the alias resolves to the
		// space file, so that denial negated the allow for the very same realpath.
		expect(settings.skills.some((entry) => entry.startsWith("-") && entry.includes(alias))).toBe(false);

		const report = JSON.parse(await readFile(path.join(runtimeDir, "skill-selection.json"), "utf8")) as {
			collisions: Array<{ kind: string; spacePath: string; fleetPath: string }>;
		};
		expect(report.collisions).toContainEqual(
			expect.objectContaining({
				kind: "same-realpath-shadow",
				spacePath: space.files["alias-probe"],
				fleetPath: path.join(alias, "SKILL.md"),
			}),
		);
	});

	it("generates identical entries from the same inputs in any discovery order (determinism)", async () => {
		// SWARM-5VSJ: two consecutive generations must be identical entry-for-entry;
		// discovery order is filesystem order, so the generator must not inherit it.
		const space = await makeSpace("space-det", ["probe-det"]);
		await addAgentSkill("fleet-det-a");
		await addAgentSkill("fleet-det-b");
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const plan = planFor("leader", [skills.find((skill) => skill.name === "probe-det")!]);
		const dirA = path.join(fixture.root, "runtime-det-a");
		const dirB = path.join(fixture.root, "runtime-det-b");
		await mkdir(dirA, { recursive: true });
		await mkdir(dirB, { recursive: true });
		const reversedPlan = { ...plan, skills: [...plan.skills].reverse() };

		await writeRuntimeFiles(dirA, plan, {
			agentDir: fixture.agentDir,
			discovery: { skills, packages: [], spaceRoot: space.root, spaceSkillsDir: space.skillDir },
		});
		await writeRuntimeFiles(dirB, reversedPlan, {
			agentDir: fixture.agentDir,
			discovery: { skills: [...skills].reverse(), packages: [], spaceRoot: space.root, spaceSkillsDir: space.skillDir },
		});
		const read = async (dir: string): Promise<string[]> => {
			const parsed = JSON.parse(await readFile(path.join(dir, "settings.json"), "utf8")) as { skills: string[] };
			return parsed.skills.map((entry) => entry.split(dir).join("<runtime>"));
		};
		expect(await read(dirB)).toEqual(await read(dirA));

		const first = await readFile(path.join(dirA, "settings.json"), "utf8");
		await writeRuntimeFiles(dirA, plan, {
			agentDir: fixture.agentDir,
			discovery: { skills, packages: [], spaceRoot: space.root, spaceSkillsDir: space.skillDir },
		});
		expect(await readFile(path.join(dirA, "settings.json"), "utf8")).toBe(first);
	});

	it("never emits another space's skill root", async () => {
		const spaceA = await makeSpace("iso-a", ["iso-probe-a"]);
		const spaceB = await makeSpace("iso-b", ["iso-probe-b"]);
		const skillsB = await discoverSkills({ cwd: spaceB.root, agentDir: fixture.agentDir });
		const planB = planFor("leader", skillsB);
		const runtimeDir = path.join(fixture.root, "runtime-iso-b");
		await mkdir(runtimeDir, { recursive: true });
		await writeRuntimeFiles(runtimeDir, planB, {
			agentDir: fixture.agentDir,
			discovery: { skills: skillsB, packages: [], spaceRoot: spaceB.root, spaceSkillsDir: spaceB.skillDir },
		});
		const settings = JSON.parse(await readFile(path.join(runtimeDir, "settings.json"), "utf8")) as { skills: string[] };
		expect(settings.skills).toContain(spaceB.skillDir);
		expect(settings.skills.some((entry) => entry.includes(spaceA.skillDir))).toBe(false);
		expect(settings.skills.some((entry) => entry.includes("iso-probe-a"))).toBe(false);
	});

	it("distinguishes \"no space\" from a space with no skills directory", async () => {
		const space = await makeSpace("space-empty", []);
		const skills = await discoverSkills({ cwd: space.root, agentDir: fixture.agentDir });
		const plan = planFor("leader", []);

		const emptySpace = buildSkillSelectionReport({
			plan,
			skills,
			homeAgentsSkillsDir: path.join(fixture.root, ".agents", "skills"),
			spaceRoot: space.root,
		});
		expect(emptySpace.spaceRootWalked).toBe(true);
		expect(emptySpace.spaceSkillsDir).toBeUndefined();
		expect(emptySpace.notes.join(" ")).toContain("no skills/ directory");

		const noSpace = buildSkillSelectionReport({
			plan,
			skills: [],
			homeAgentsSkillsDir: path.join(fixture.root, ".agents", "skills"),
		});
		expect(noSpace.spaceRootWalked).toBe(false);
		expect(noSpace.notes.join(" ")).toContain("no space root");
	});
});
