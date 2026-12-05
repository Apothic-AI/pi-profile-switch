/**
 * SkillRegistry: mirrors Pi's native skill discovery result as a
 * name → final SKILL.md mapping.
 *
 * Implemented on top of the Pi SDK's DefaultResourceLoader pointed at the
 * real agent dir and cwd, so discovery rules and same-name priority stay
 * Pi's own — this module never re-implements directory scanning.
 *
 * Extensions are NOT loaded during discovery (`noExtensions`): extension code
 * must never execute as a side effect of resolving a profile. Skills that
 * extensions contribute at runtime are therefore absent here — they load with
 * their extension instead of being referenced by profiles.
 *
 * Discovery re-runs on every call, so newly added/removed skills are
 * reflected immediately (glob references re-expand at every start).
 */

import { DefaultResourceLoader, loadSkillsFromDir, SettingsManager } from "@earendil-works/pi-coding-agent";

import { spaceRootForSkillsDir, spaceSkillDirsForCwd } from "./space-skills.ts";

export interface SkillEntry {
	/** Pi skill name (the profile-facing identity). */
	name: string;
	/** Absolute path of the winning SKILL.md (or lone .md) file. */
	filePath: string;
	/** Discovery source, e.g. "auto", "local", "space-local", or a package
	 *  source string. */
	source: string;
	/** "user" | "project" | "space" | "temporary" (Pi's SourceScope, plus the
	 *  fleet's space-local scope). */
	scope: string;
	/** "package" when contributed by an installed package, else "top-level". */
	origin: string;
	/** Package install root for package-origin skills (patterns are relative to it). */
	baseDir?: string;
	/** The owning space for a `scope: "space"` entry. */
	spaceRoot?: string;
	/** The space's `skills/` directory. The generated settings allow this
	 *  DIRECTORY (not each SKILL.md), so a fresh Pi process re-scans it and a
	 *  skill added after generation still surfaces (SWARM-5VSJ). */
	spaceSkillsDir?: string;
	/** A same-name discovery entry this space-local skill replaced. The
	 *  replaced path is denied in the generated settings so the space copy is
	 *  the one Pi loads; absent when the space-local name was new. */
	shadowedFilePath?: string;
}

export interface DiscoverSkillsOptions {
	cwd: string;
	agentDir: string;
	/**
	 * Whether the project at `cwd` is trusted (the launcher's trust check).
	 * Untrusted projects are never scanned: no project skills, no project
	 * settings packages. Defaults to false.
	 */
	projectTrusted?: boolean;
	/** Space-local skill roots to merge. Defaults to the root derived from
	 *  `cwd`'s `.pi/launch.env` marker; supplied explicitly by tests. */
	spaceSkillDirs?: string[];
}

/** Loads `<space>/skills` with Pi's own directory rules, then tags every entry
 *  as space-local. Pi's loader is reused (rather than a local walk) so a
 *  space-local skill is validated exactly like any other skill. */
function loadSpaceSkills(dirs: readonly string[]): SkillEntry[] {
	const entries: SkillEntry[] = [];
	for (const dir of dirs) {
		const { skills } = loadSkillsFromDir({ dir, source: "space-local" });
		for (const skill of skills) {
			entries.push({
				name: skill.name,
				filePath: skill.filePath,
				source: "space-local",
				scope: "space",
				origin: "top-level",
				baseDir: skill.baseDir,
				spaceRoot: spaceRootForSkillsDir(dir),
				spaceSkillsDir: dir,
			});
		}
	}
	return entries;
}

/** Merges space-local skills into Pi's native discovery result.
 *
 *  A space-local skill WINS a same-name collision: the space is the more
 *  specific scope, the same precedence Pi gives a project skill over a user
 *  skill. The replaced fleet path is recorded on the entry so the settings
 *  generator can deny it (omission is not enough: Pi would keep loading the
 *  fleet copy and silently shadow the space one), and it is reported as
 *  "superseded" rather than dropped from the accounting. */
function mergeSpaceSkills(native: SkillEntry[], space: SkillEntry[]): SkillEntry[] {
	const byName = new Map<string, SkillEntry>();
	for (const skill of native) {
		if (!byName.has(skill.name)) byName.set(skill.name, skill);
	}
	const merged = [...byName.values()];
	for (const skill of space) {
		const existing = byName.get(skill.name);
		if (existing === undefined) {
			byName.set(skill.name, skill);
			merged.push(skill);
			continue;
		}
		const index = merged.indexOf(existing);
		const replacement: SkillEntry = { ...skill, shadowedFilePath: existing.filePath };
		if (index >= 0) merged[index] = replacement;
		byName.set(skill.name, replacement);
	}
	return merged;
}

export async function discoverSkills(options: DiscoverSkillsOptions): Promise<SkillEntry[]> {
	// Project trust comes from the caller's trust check: discovery is the only
	// place project resources enter a plan's reference vocabulary (their
	// visibility in the session is Pi's, not the plan's).
	const settingsManager = SettingsManager.create(options.cwd, options.agentDir, {
		projectTrusted: options.projectTrusted ?? false,
	});
	const loader = new DefaultResourceLoader({
		cwd: options.cwd,
		agentDir: options.agentDir,
		settingsManager,
		noExtensions: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	// Pi installs missing configured packages during resolve(); discovery must
	// stay read-only (no network, no mutations), so offline mode is forced for
	// the duration of the load. The spawned pi decides on installs itself at
	// startup, with its own progress UI. Known limitation: skills of a
	// not-yet-installed package cannot be referenced until after a reload.
	const savedOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	try {
		await loader.reload();
	} finally {
		if (savedOffline === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = savedOffline;
	}
	return mergeSpaceSkills(
		loader.getSkills().skills.flatMap((skill) => {
			// Project-scoped package skills stay out of the reference vocabulary:
			// their packages live under the project's .pi/npm and Pi discovers their
			// skills natively, so a profile reference would add nothing. Project
			// .pi/skills and ancestor .agents/skills are referenceable.
			if (skill.sourceInfo.origin === "package" && skill.sourceInfo.scope === "project") {
				return [];
			}
			return [
				{
					name: skill.name,
					filePath: skill.filePath,
					source: skill.sourceInfo.source,
					scope: skill.sourceInfo.scope,
					origin: skill.sourceInfo.origin,
					baseDir: skill.sourceInfo.baseDir,
				},
			];
		}),
		loadSpaceSkills(options.spaceSkillDirs ?? spaceSkillDirsForCwd(options.cwd)),
	);
}
