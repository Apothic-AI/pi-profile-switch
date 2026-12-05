/**
 * SkillSelectionReport: every scanned skill, whether it surfaced, and the
 * reason for each one that did not.
 *
 * Why this exists (SWARM-9CTE). A profile's `skills` list is an allowlist, but
 * the omission was SILENT: the file was present, readable and referenced by its
 * space, and simply never appeared in the lane's available-skills list. The
 * counts in this investigation did not reconcile either — "163 scanned, 19
 * allowlisted, 17 surfaced, 19 injected" — because no surface named its
 * population. This report names it: the scanned population is the merged
 * discovery result, every surfaced entry names the route that surfaced it, and
 * every unsurfaced entry names why it was excluded. `scanned = surfaced +
 * unsurfaced` is enforced, not assumed.
 *
 * The same disclosure rule as `lane-mode-native.py` and the mirror gate: a
 * count without its population is not evidence.
 */

import { realpathSync } from "node:fs";
import path from "node:path";

import type { ActivationPlan } from "./profile-resolver.ts";
import type { SkillEntry } from "./skill-registry.ts";

/** How a skill reached the lane. */
export type SkillSurfaceVia =
	/** Named by the profile and additively allowed by absolute path. */
	| "profile-allowlist"
	/** Named by the profile, under ~/.agents/skills, so Pi auto-discovers it. */
	| "auto-discovered"
	/** Auto-included from the lane's own space root, not profile-governed. */
	| "space-local"
	/** Named by the profile, contributed by a package allowlist entry. */
	| "package-allowlist"
	/** Kind undeclared: everything Pi can discover is visible. */
	| "native";

/** Why a scanned skill did not reach the lane. */
export type SkillOmissionReason =
	| "not-in-profile-allowlist"
	| "package-not-in-allowlist"
	| "project-scope"
	| "overlay-disabled";

export interface SkillSelectionSurface {
	name: string;
	filePath: string;
	via: SkillSurfaceVia;
}

export interface SkillSelectionOmission {
	name: string;
	filePath: string;
	reason: SkillOmissionReason;
}

/** A space-local skill that replaced a same-name fleet skill. */
export interface SkillSelectionSuperseded {
	name: string;
	spacePath: string;
	fleetPath: string;
	/** True when the fleet path is a symlink alias of the space path. The
	 *  redundant denial is then omitted, because denying it would negate the
	 *  space allow for the same file (SWARM-5VSJ). */
	sameRealpath: boolean;
}

/** A generated denial and a space allow that name the SAME file. The allow is
 *  kept (or the user's own exclusion is reported rather than overridden); the
 *  point is that the collision is never silent. */
export type SkillSelectionCollisionKind = "same-realpath-shadow" | "same-realpath-user-exclusion";

export interface SkillSelectionCollision {
	name: string;
	/** The allowed space path. */
	spacePath: string;
	/** The path the denial would have named (same realpath as the space path). */
	fleetPath: string;
	kind: SkillSelectionCollisionKind;
}

export interface SkillSelectionCounts {
	/** Merged reference set: Pi discovery, with same-name entries replaced by
	 *  a space-local skill (the replacement is the scanned entry). */
	scanned: number;
	surfaced: number;
	unsurfaced: number;
	/** Fleet entries replaced by a same-name space-local skill. Counted here,
	 *  not in `scanned`/`unsurfaced` (they are not this lane's population). */
	superseded: number;
}

export interface SkillSelectionReport {
	profile: string;
	source: string;
	/** True when the profile declared `skills`: a fleet-wide allowlist. */
	skillsDeclared: boolean;
	/** The lane's own space root, when one was resolved. */
	spaceRoot?: string;
	/** The space's `skills/` directory that was walked, when a space was
	 *  resolved. The directory may be empty or not exist yet; only an absent
	 *  spaceRoot means "no space". */
	spaceSkillsDir?: string;
	/** Whether a space root was found and walked at all ("no space" vs
	 *  "no space skills"). */
	spaceRootWalked: boolean;
	counts: SkillSelectionCounts;
	surfaced: SkillSelectionSurface[];
	unsurfaced: SkillSelectionOmission[];
	superseded: SkillSelectionSuperseded[];
	collisions: SkillSelectionCollision[];
	notes: string[];
}

/** Human-readable reason text, shared by `/profile status` and the docs. */
export const SKILL_OMISSION_TEXT: Record<SkillOmissionReason, string> = {
	"not-in-profile-allowlist": "present on disk, not named by the profile's skills allowlist",
	"package-not-in-allowlist": "package skill, not named by the profile's package allowlist",
	"project-scope": "project-scope skill; Pi owns it and the profile does not narrow it",
	"overlay-disabled": "removed by the runtime overlay",
};

const EXTENSION_NOTE =
	"extension-contributed skills load through their own extension after profile discovery and are outside this accounting: pi-hermes-memory contributes its global procedural-memory skills and projects-memory/<space>/skills (see DECISIONS.md, 2026-12-04).";

function tryRealpath(p: string): string {
	try {
		return realpathSync(p);
	} catch {
		return path.resolve(p);
	}
}

function isUnderPath(target: string, root: string): boolean {
	const relative = path.relative(root, target);
	if (relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)) return true;
	const norm = path.relative(tryRealpath(root), tryRealpath(target));
	return norm !== "" && !norm.startsWith("..") && !path.isAbsolute(norm);
}

function surfaceVia(
	skill: SkillEntry,
	skillsDeclared: boolean,
	homeAgentsSkillsDir: string,
): SkillSurfaceVia {
	if (!skillsDeclared) return "native";
	if (skill.scope === "space") return "space-local";
	if (skill.origin === "package") return "package-allowlist";
	if (isUnderPath(skill.filePath, homeAgentsSkillsDir)) return "auto-discovered";
	return "profile-allowlist";
}

function omissionReason(
	skill: SkillEntry,
	skillsDeclared: boolean,
): SkillOmissionReason {
	if (!skillsDeclared) return "overlay-disabled";
	if (skill.scope === "project") return "project-scope";
	if (skill.origin === "package") return "package-not-in-allowlist";
	return "not-in-profile-allowlist";
}

export interface BuildSkillSelectionReportInput {
	plan: ActivationPlan;
	/** The full merged discovery result the plan was resolved against. */
	skills: SkillEntry[];
	/** Pi's HOME-level auto-discovered skill dir (~/.agents/skills). */
	homeAgentsSkillsDir: string;
	/** The lane's own space root, when resolved. */
	spaceRoot?: string;
	/** The space's `skills/` directory, when a space was resolved (it may be
	 *  empty or not exist yet). */
	spaceSkillsDir?: string;
	/** Same-realpath denials the generator omitted or reported. */
	collisions?: SkillSelectionCollision[];
}

export function buildSkillSelectionReport(input: BuildSkillSelectionReportInput): SkillSelectionReport {
	const { plan, skills, homeAgentsSkillsDir, spaceRoot, spaceSkillsDir } = input;
	const skillsDeclared = plan.resourceSelection.skills;

	// Every list is sorted: discovery order is filesystem order, and a report
	// whose population order changes between generations is harder to diff and
	// invites "the population changed" when only readdir did (SWARM-5VSJ).
	const byNamePath = (a: { name: string; filePath: string }, b: { name: string; filePath: string }): number =>
		a.name.localeCompare(b.name) || a.filePath.localeCompare(b.filePath);
	const surfaced: SkillSelectionSurface[] = plan.skills
		.map((skill) => ({
			name: skill.name,
			filePath: skill.filePath,
			via: surfaceVia(skill, skillsDeclared, homeAgentsSkillsDir),
		}))
		.sort(byNamePath);
	const selectedKeys = new Set(plan.skills.map((skill) => `${skill.name}\u0000${skill.filePath}`));
	const unsurfaced: SkillSelectionOmission[] = skills
		.filter((skill) => !selectedKeys.has(`${skill.name}\u0000${skill.filePath}`))
		.map((skill) => ({
			name: skill.name,
			filePath: skill.filePath,
			reason: omissionReason(skill, skillsDeclared),
		}))
		.sort(byNamePath);
	const superseded: SkillSelectionSuperseded[] = plan.skills
		.filter((skill) => skill.scope === "space" && skill.shadowedFilePath !== undefined)
		.map((skill) => ({
			name: skill.name,
			spacePath: skill.filePath,
			fleetPath: skill.shadowedFilePath!,
			sameRealpath: tryRealpath(skill.filePath) === tryRealpath(skill.shadowedFilePath!),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	// Dedupe before counting: the same collision can be reached from discovery
	// and from a user exclusion, and a report that double-counts one file is
	// the arithmetic defect this module guards against.
	const collisions: SkillSelectionCollision[] = [...(input.collisions ?? [])]
		.filter(
			(collision, index, list) =>
				index ===
				list.findIndex(
					(other) => other.kind === collision.kind && other.fleetPath === collision.fleetPath,
				),
		)
		.sort(
			(a, b) =>
				a.kind.localeCompare(b.kind) ||
				a.name.localeCompare(b.name) ||
				a.fleetPath.localeCompare(b.fleetPath),
		);

	const counts: SkillSelectionCounts = {
		scanned: skills.length,
		surfaced: surfaced.length,
		unsurfaced: unsurfaced.length,
		superseded: superseded.length,
	};
	// The report must never disagree with itself: a population count that does
	// not add up is the defect this module exists to surface.
	if (counts.surfaced + counts.unsurfaced !== counts.scanned) {
		throw new Error(
			`skill-selection report does not reconcile: scanned=${counts.scanned} surfaced=${counts.surfaced} unsurfaced=${counts.unsurfaced}`,
		);
	}

	const notes = [EXTENSION_NOTE];
	const spaceLocalScanned = skills.filter((skill) => skill.scope === "space").length;
	if (spaceRoot === undefined) {
		notes.push(
			"no space root: no ancestor of the lane's cwd carries both .pi/launch.env and AGENTS.md, so no space-local skill root was walked — this is \"no space\", not \"no space skills\".",
		);
	} else if (spaceSkillsDir === undefined) {
		notes.push(
			`space root walked: ${spaceRoot}; it has no skills/ directory, so zero space-local skills were scanned (the root is known, the population is empty).`,
		);
	} else {
		notes.push(
			`space root walked: ${spaceRoot}; the generated settings allow the DIRECTORY ${spaceSkillsDir} as a live root (${spaceLocalScanned} skill(s) scanned there), so a fresh Pi re-scans it and a skill added after generation still surfaces. This report's scanned population is the generation-time set: such a later skill is visible to Pi but is not listed here until the next generation.`,
		);
	}
	if (unsurfaced.length > 0) {
		notes.push(
			"An unsurfaced skill is present on disk and excluded by the profile's allowlist; it is not a failed install.",
		);
	}
	if (superseded.some((entry) => !entry.sameRealpath)) {
		notes.push(
			"superseded: a space-local copy replaced a same-name fleet skill at a different path (the space is the more specific scope); the fleet path is denied so the space copy is the one Pi loads.",
		);
	}
	if (superseded.some((entry) => entry.sameRealpath)) {
		notes.push(
			"same-realpath superseded: the fleet path is a symlink alias of the space path, so no denial is emitted for it — denying it would negate the space allow for the same file.",
		);
	}
	if (collisions.length > 0) {
		notes.push(
			`same-realpath collisions: ${collisions.length} generated/user exclusion(s) name the same file as a space allow; the allow is kept and each collision is reported above rather than silently dropping the allow.`,
		);
	}

	return {
		profile: plan.profile,
		source: plan.source,
		skillsDeclared,
		...(spaceRoot !== undefined ? { spaceRoot } : {}),
		...(spaceSkillsDir !== undefined ? { spaceSkillsDir } : {}),
		spaceRootWalked: spaceRoot !== undefined,
		counts,
		surfaced,
		unsurfaced,
		superseded,
		collisions,
		notes,
	};
}
