/**
 * Spawns the real `pi` binary as a subprocess (ADR-0005).
 *
 * The spawned pi gets: the pi-profile extension via `-e` and the user's
 * arguments verbatim. stdio is inherited so interactive
 * TUI, text, JSON, and RPC modes all behave natively; exit codes and
 * signals propagate.
 */

import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_PROFILE_NAME, type ProfileModel } from "../profile-catalog.ts";
import type { GeneratedRuntime } from "../settings-generator.ts";

/** The argv inputs: user arguments plus the recorded trust override. */
export interface PiArgsOptions {
	/** User arguments, forwarded verbatim. */
	piArgs: string[];
	/** Trust override recorded by the launcher; re-applied natively for the default profile. */
	trustOverride: boolean | undefined;
	/** The applied profile's declared model, re-asserted ahead of resume flags
	 *  so it beats the model recorded in a resumed session (swarm-prmho). */
	profileModel?: ProfileModel;
	/** swarm-prmho opt-in: true keeps a resumed session's recorded model. */
	preserveRecordedModel?: boolean;
}

export interface SpawnPiOptions extends PiArgsOptions {
	/** Generated runtime dir + env. */
	generated: GeneratedRuntime;
	/** The profile the launcher actually applied. */
	profile: string;
	/** The pi-modes key the applied profile declares, if any. */
	mode?: string;
	/** The launcher's project-trust determination. Gates the project-mode
	 *  confirmation exactly as it gates `--approve`: one determination, applied
	 *  to both the resolver's reads and Pi's own visibility. */
	projectTrusted: boolean;
}

const EXTENSION_ENTRY = fileURLToPath(new URL("../../extensions/pi-profile/index.ts", import.meta.url));

/** Pure argv construction for the spawned pi: extension entry,
 *  trust re-application, then user args verbatim. */
/** Flags that open an existing session. Pi resolves an explicit launch
 *  `--model` before any recorded session model (dist/main.js
 *  `buildSessionOptions`; dist/core/sdk.js restores the recorded model only
 *  when no model was supplied), so re-asserting the profile model ahead of
 *  these flags is what makes the profile win on resume. */
const RESUME_FLAGS = new Set(["--continue", "-c", "--resume", "-r", "--session", "--session-id", "--fork"]);

/** Pi flags that consume the following argv element as their value. The
 *  scan skips those values so a value that merely spells `--model` is not
 *  mistaken for an explicit model choice. */
const VALUE_FLAGS = new Set([
	"--mode", "--provider", "--model", "--api-key", "--system-prompt",
	"--append-system-prompt", "--name", "-n", "--session", "--session-id",
	"--fork", "--session-dir", "--models", "--tools", "-t",
	"--exclude-tools", "-xt", "--thinking", "--export", "--extension", "-e",
	"--skill", "--prompt-template", "--theme", "--use-theme",
]);

/** The profile-model argv to inject ahead of the user's pi args (swarm-prmho).
 *
 *  A profile's declared model reaches Pi only as generated `settings.json`
 *  defaults, and Pi consults those defaults for a new session only: on a
 *  resumed or continued session the model recorded in the session file wins
 *  and the settings default is never reached, so a persisted session model
 *  silently overrides the profile that launched the process. Injecting the
 *  declared model as an explicit `--model` (and its declared thinking level
 *  as `--thinking`) ahead of the resume flags makes Pi's own precedence do
 *  the work: an explicit launch model is resolved before the recorded one.
 *
 *  Deliberately not injected when: the profile declares no model; the
 *  profile opts in with `preserveRecordedModel: true`; the caller already
 *  chose a model (`--model`/`--provider` anywhere before Pi's `--`); the
 *  launch is ephemeral (`--no-session`); or no resume flag is present
 *  (fresh launches keep the settings/scope path). Everything after Pi's
 *  `--` separator is positional, so the scan stops there. */
function injectedProfileModelArgs(options: PiArgsOptions): string[] {
	const model = options.profileModel;
	if (model === undefined || options.preserveRecordedModel === true) return [];
	let resumes = false;
	let explicit = false;
	let ephemeral = false;
	let skipNext = false;
	for (const arg of options.piArgs) {
		if (arg === "--") break;
		if (skipNext) {
			skipNext = false;
			continue;
		}
		if (arg === "--model" || arg === "--provider") explicit = true;
		else if (arg === "--no-session") ephemeral = true;
		else if (RESUME_FLAGS.has(arg)) resumes = true;
		if (VALUE_FLAGS.has(arg)) skipNext = true;
	}
	if (!resumes || explicit || ephemeral) return [];
	const args = ["--model", model.provider + "/" + model.id];
	if (model.thinkingLevel !== undefined) args.push("--thinking", model.thinkingLevel);
	return args;
}
export function buildPiArgs(options: PiArgsOptions): string[] {
	const args = ["-e", EXTENSION_ENTRY];
	// Re-apply the recorded one-run trust input for every profile: the same input
	// decided the launcher's project reads, so Pi must decide the same way.
	if (options.trustOverride === true) args.push("--approve");
	if (options.trustOverride === false) args.push("--no-approve");
	// swarm-prmho: ahead of the user's args, so Pi resolves the profile model
	// before it would restore the model recorded in a resumed session.
	args.push(...injectedProfileModelArgs(options));
	args.push(...options.piArgs);
	return args;
}

/** The environment for the spawned pi: inherited, then the generated instance,
 *  then the launch identity the applied profile declares.
 *
 *  The identity is derived from the profile and **never defaulted**. A profile
 *  that names a pi-modes key labels its lane, so a lane started without a role on
 *  its command line — a herdr restore that replays a recorded
 *  `pi-profile --session …` — comes back with the role its profile implies
 *  instead of starting silently roleless (swarm-vcr9). A profile that names no
 *  key gets no role invented for it: `worker` for a lane whose provenance is
 *  unknown is a confident lie, which is worse than reporting the absence.
 *  An *inherited* role is not a declaration either: it belongs to the parent's
 *  launch, so it is dropped before the profile is consulted. Otherwise a
 *  profile that declares none (the builtin default, a read-only `ask`) hands its
 *  child the caller's role — `pi-profile ask` run from a leader lane comes up
 *  labelled leader — and the roleless report below never fires, so the label is
 *  silent as well as wrong. */
export function buildPiEnv(options: SpawnPiOptions, inherited: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...inherited, ...options.generated.env };
	delete env.PI_CODING_AGENT_SESSION_DIR;
	// The applied profile is the only source of this launch's role, so an
	// inherited value is cleared first and only a declaration can set one. Delete
	// the key rather than assigning undefined: a key holding undefined still reads
	// as present to `/proc/<pid>/environ` consumers.
	delete env.PI_MODE;
	if (options.mode !== undefined) {
		env.PI_MODE = options.mode;
		// Project mode definitions are Pi's project-trust decision, and the launcher
		// has already made that decision for this launch. Confirming them re-applies
		// it instead of leaving a restored lane on the global fallback asking for a
		// relaunch. pi-modes scopes this acceptance to the process: it records nothing.
		if (options.projectTrusted && env.PI_MODE_CONFIRM_PROJECT === undefined) env.PI_MODE_CONFIRM_PROJECT = "1";
	}
	// PI_PROFILE ranks above every saved selection, so an inherited value is the
	// parent's rather than this launch's; it is carried, never overwritten (a
	// spawner that set one made a choice), and only its absence is filled in so the
	// child describes itself. The builtin default declares nothing, so it adds no
	// identity — its absence keeps nested launches resolving as they do natively.
	if (env.PI_PROFILE === undefined && options.profile !== DEFAULT_PROFILE_NAME) env.PI_PROFILE = options.profile;
	return env;
}

/** What to call the applied profile in the roleless report. */
function profileSubject(profile: string): string {
	return profile === DEFAULT_PROFILE_NAME ? "the builtin default profile" : `profile "${profile}"`;
}

export async function spawnPi(options: SpawnPiOptions): Promise<number> {
	const env = buildPiEnv(options);
	// No silent roleless start. This is the only point that knows the final
	// environment, so the absence is reported here, once, on the launcher's own
	// stderr channel. It reports rather than refuses: a profile that is not a
	// fleet role (the builtin default, a read-only `ask`) is a legitimate
	// launch, and a refusal there would break the launcher's normal use.
	if (env.PI_MODE === undefined) {
		const remedy = options.profile === DEFAULT_PROFILE_NAME
			? `launch a named profile that declares "mode" to label a lane`
			: `declare "mode" in the profile to label this lane`;
		// Its own channel, not `notice:`/`warning:`: those mean the instance sweep's
		// findings, and a launch identity is not a sweep finding. A distinct label is
		// also what makes this greppable in a lane's boot output.
		console.error(
			`pi-profile: role: ${profileSubject(options.profile)} declares no "mode", so the spawned pi carries no PI_MODE and this lane's role is unknown (never defaulted); ${remedy}`,
		);
	}

	const child = spawn("pi", buildPiArgs(options), {
		stdio: "inherit",
		env,
	});

	// The child's fate is wired before any await. An instantly-exiting `pi` — a
	// bad argument, a missing model, the stub the tests spawn — emits `exit` while
	// an awaited write is still in flight, and an event emitted with no listener is
	// gone: the launch then dies on an unsettled top-level await (exit 13) with no
	// word about the child, instead of reporting its status.
	const exited = new Promise<number>((resolve, reject) => {
		child.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") {
				reject(new Error(`pi binary not found on PATH`));
			} else {
				reject(error);
			}
		});
		child.on("exit", (code, signal) => {
			if (code !== null) resolve(code);
			else resolve(signal === "SIGINT" ? 130 : 1);
		});
	});
	// The rejection is surfaced at the `await exited` below; without a handler on
	// the record, a spawn error while the pid write is still pending would be an
	// unhandled rejection and take the launcher down before it can be reported.
	exited.catch(() => {});

	// Signal forwarding is live as soon as the child exists, not after the pid
	// write: a SIGINT in that window must reach pi, not be swallowed.
	const onSigint = () => child.kill("SIGINT");
	const onSigterm = () => child.kill("SIGTERM");
	process.on("SIGINT", onSigint);
	process.on("SIGTERM", onSigterm);

	// Liveness token for the next launch's startup sweep (runtime-cleanup.ts).
	// Best-effort: the dir was just written by generateRuntimeDir, so this can
	// only fail under disk/permission trouble that would have surfaced earlier.
	if (child.pid !== undefined) {
		try {
			await writeFile(path.join(options.generated.runtimeDir, "pid"), String(child.pid));
		} catch (error) {
			console.error(`pi-profile: warning: could not write pid file: ${(error as Error).message}`);
		}
	}

	try {
		return await exited;
	} finally {
		process.off("SIGINT", onSigint);
		process.off("SIGTERM", onSigterm);
	}
}
