/**
 * Space-local skills: the `<space>/skills` root of the fleet space a lane was
 * launched in.
 *
 * Why this exists (SWARM-9CTE). A profile's `skills` list is a FLEET-WIDE name
 * allowlist: it governs the agentDir skills and the HOME-level
 * `~/.agents/skills`. A skill installed into the space that owns the work
 * (`~/.sysops/skills`, `~/.overlord/skills`, `<repo>/skills`) was neither
 * scanned by Pi (it is not one of Pi's native roots) nor selectable by the
 * profile, so it was invisible in the lane that needed it — silently, because
 * nothing in the session names the skills that were left out.
 *
 * A space-local root is not fleet-wide: it belongs to the space. Two lanes on
 * different spaces must therefore see different space-local sets from the same
 * profile file. That is what the space marker gives us: the fleet already marks
 * every space with `.pi/launch.env`, and `pil` already walks up from the cwd to
 * find it. The nearest ancestor carrying that marker is the lane's space, and
 * only that space's `skills` directory is added.
 *
 * The marker is deliberately the fleet's own (`.pi/launch.env`), not
 * `AGENTS.md`: a worktree inherits the repo's `.pi/launch.env`, so a lane in
 * `.../worktrees/yellowstone/<lane>` resolves to that worktree and never to a
 * sibling checkout's skill root.
 */

import { existsSync } from "node:fs";
import path from "node:path";

/** The fleet's space marker. Same file `pil` reads for role/launch defaults. */
const SPACE_MARKER = path.join(".pi", "launch.env");
/** A space also carries the fleet's shared instruction file (`spaces/AGENTS.md`
 *  names both as the space contract). Requiring both keeps a stray
 *  `.pi/launch.env` from declaring a random checkout a space. */
const SPACE_INSTRUCTIONS = "AGENTS.md";

function isSpaceRoot(dir: string): boolean {
	return existsSync(path.join(dir, SPACE_MARKER)) && existsSync(path.join(dir, SPACE_INSTRUCTIONS));
}

/** Directory inside a space that holds its space-local skills. */
export const SPACE_SKILLS_DIR_NAME = "skills";

/** Walks up from `cwd` to the nearest ancestor carrying `.pi/launch.env`.
 *  Returns the absolute space root, or undefined when the lane is not inside
 *  a space (a bare checkout, /tmp, the user's home without a marker). */
export function findSpaceRoot(cwd: string): string | undefined {
	let dir = path.resolve(cwd);
	for (;;) {
		if (isSpaceRoot(dir)) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

/** The `<space>/skills` root for a cwd, or undefined when the lane has no
 *  space marker. Existence is NOT required here: the caller decides whether an
 *  absent root is a no-op. */
export function spaceSkillsDirForCwd(cwd: string): string | undefined {
	const root = findSpaceRoot(cwd);
	return root === undefined ? undefined : path.join(root, SPACE_SKILLS_DIR_NAME);
}

/** Existing space-local skill roots for a cwd (at most one today). An absent
 *  `skills/` directory is omitted so a space without space-local skills costs
 *  no scan. */
export function spaceSkillDirsForCwd(cwd: string): string[] {
	const dir = spaceSkillsDirForCwd(cwd);
	return dir !== undefined && existsSync(dir) ? [dir] : [];
}

/** The space root that owns a space-local skills directory. */
export function spaceRootForSkillsDir(dir: string): string {
	return path.dirname(path.resolve(dir));
}
