/**
 * Launch identity: the role a lane carries comes from the profile the launcher
 * applied, never from the command line it was started with (swarm-vcr9).
 *
 * The measured defect: a herdr restore replays a recorded launch line —
 * `pi-profile --session <uuid>` — which carries no role, so the profile is the
 * only identity left to read. Two halves are covered here: a profile that names
 * a pi-modes key labels its child, and a profile that names none is reported
 * rather than defaulted — including when the *parent* carried a role, which the
 * child must not inherit.
 *
 * The child in these tests is a stub `pi` on PATH, which makes the assertion
 * possible at all: a full pi reads stdin until EOF and exits, so its /proc entry
 * is gone before it can be inspected. The stub records its own
 * /proc/self/environ, so what is compared is the environment the kernel handed a
 * real child of the launcher — not a value the launcher echoed back.
 */

import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildPiEnv } from "../src/launcher/spawn.ts";
import type { GeneratedRuntime } from "../src/settings-generator.ts";
import { launcherEnv, runLauncher } from "./helpers/launcher-runner.ts";
import { createPiFixture, type PiFixture } from "./helpers/pi-fixture.ts";

const generated: GeneratedRuntime = {
	runtimeDir: "/tmp/runtime",
	env: { PI_CODING_AGENT_DIR: "/tmp/runtime" },
	warnings: [],
};

function spawnOptions(overrides: Partial<Parameters<typeof buildPiEnv>[0]> = {}): Parameters<typeof buildPiEnv>[0] {
	return {
		generated,
		piArgs: [],
		trustOverride: undefined,
		profile: "leader",
		projectTrusted: true,
		...overrides,
	};
}

describe("buildPiEnv — the applied profile supplies the role", () => {
	it("exports the declared mode plus the profile, and confirms project modes on a trusted project", () => {
		const env = buildPiEnv(spawnOptions({ mode: "leader" }), {});
		expect(env.PI_MODE).toBe("leader");
		expect(env.PI_PROFILE).toBe("leader");
		expect(env.PI_MODE_CONFIRM_PROJECT).toBe("1");
	});

	it("never defaults a role for a profile that declares none, under a clean parent", () => {
		const env = buildPiEnv(spawnOptions({ mode: undefined }), {});
		// Absence, not a falsy value: no PI_MODE key reaches the child at all.
		expect("PI_MODE" in env).toBe(false);
		expect(Object.hasOwn(env, "PI_MODE")).toBe(false);
		expect(env.PI_MODE_CONFIRM_PROJECT).toBeUndefined();
	});

	it("lets the applied profile outrank an inherited role", () => {
		const env = buildPiEnv(spawnOptions({ mode: "worker" }), { PI_MODE: "leader", PI_PROFILE: "leader" });
		expect(env.PI_MODE).toBe("worker");
		// The spawner's profile selection is carried, never rewritten.
		expect(env.PI_PROFILE).toBe("leader");
	});

	it("does not accept project modes on an untrusted project", () => {
		const env = buildPiEnv(spawnOptions({ mode: "leader", projectTrusted: false }), {});
		expect(env.PI_MODE).toBe("leader");
		expect(env.PI_MODE_CONFIRM_PROJECT).toBeUndefined();
	});

	it("drops an inherited role when the profile declares none", () => {
		const env = buildPiEnv(spawnOptions({ mode: undefined, profile: "ask" }), { PI_MODE: "leader" });
		// The parent's role must not become the child's: `pi-profile ask` run from a
		// leader lane is unlabelled, not a leader. Assert absence, not a falsy value —
		// a key holding `undefined` is still a key to /proc/<pid>/environ readers.
		expect("PI_MODE" in env).toBe(false);
		expect(Object.hasOwn(env, "PI_MODE")).toBe(false);
	});

	it("carries the spawner's PI_PROFILE, and the builtin default adds no identity", () => {
		const env = buildPiEnv(spawnOptions({ mode: undefined, profile: "default" }), { PI_PROFILE: "worker" });
		// PI_PROFILE is an explicit launch selection, carried rather than rewritten
		// (ADR-0020); the builtin default adds no identity of its own.
		expect(env.PI_PROFILE).toBe("worker");
		expect("PI_MODE" in env).toBe(false);
	});
});

describe("a launched child carries the identity the profile declares", () => {
	let fixture: PiFixture;
	let stubDir: string;
	let envOut: string;

	beforeEach(async () => {
		fixture = await createPiFixture();
		stubDir = path.join(fixture.root, "stub-bin");
		envOut = path.join(fixture.root, "child-environ.txt");
		await mkdir(stubDir, { recursive: true });
		const stub = path.join(stubDir, "pi");
		await writeFile(stub, `#!/bin/sh\ntr '\\0' '\\n' < /proc/self/environ > "$PI_STUB_ENV_OUT"\nexit 0\n`);
		await chmod(stub, 0o755);
	});

	afterEach(async () => {
		await rm(fixture.root, { recursive: true, force: true });
	});

	function stubEnv(): NodeJS.ProcessEnv {
		const env = launcherEnv(fixture);
		env.PATH = `${stubDir}${path.delimiter}${env.PATH ?? ""}`;
		env.PI_STUB_ENV_OUT = envOut;
		return env;
	}

	async function writeProfile(name: string, definition: Record<string, unknown>): Promise<void> {
		const dir = path.join(fixture.profileSwitchDir, "profiles");
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, `${name}.json`), JSON.stringify(definition));
	}

	it("exports PI_MODE and PI_PROFILE for a profile that names a mode", async () => {
		await writeProfile("worker", { mode: "worker" });
		const result = await runLauncher(fixture, ["worker"], stubEnv());
		expect(result.code).toBe(0);
		const childEnv = await readFile(envOut, "utf8");
		expect(childEnv).toMatch(/^PI_MODE=worker$/m);
		expect(childEnv).toMatch(/^PI_PROFILE=worker$/m);
		expect(result.stderr).not.toMatch(/declares no "mode"/);
	}, 60_000);

	it("labels a restore-shaped launch from the saved profile, with no role on the command line", async () => {
		await writeProfile("worker", { mode: "worker" });
		// The launch line a herdr restore replays: no positional profile, no role.
		await writeFile(
			path.join(fixture.profileSwitchDir, "pi-profile-state.json"),
			JSON.stringify({ activeProfile: "worker" }),
		);
		const result = await runLauncher(fixture, ["--session", "00000000-0000-7000-8000-000000000000"], stubEnv());
		expect(result.code).toBe(0);
		const childEnv = await readFile(envOut, "utf8");
		expect(childEnv).toMatch(/^PI_MODE=worker$/m);
	}, 60_000);

	it("does not let a parent lane's role relabel a roleless launch", async () => {
		await writeProfile("ask", {});
		const env = stubEnv();
		// The measured defect: a leader lane runs `pi-profile ask` inside its own
		// shell, so the launcher inherits PI_MODE=leader while ask declares none.
		env.PI_MODE = "leader";
		const result = await runLauncher(fixture, ["ask"], env);
		expect(result.code).toBe(0);
		const childEnv = await readFile(envOut, "utf8");
		expect(childEnv).not.toMatch(/^PI_MODE=/m);
		expect(result.stderr).toMatch(/pi-profile: role: profile "ask" declares no "mode"/);
	}, 60_000);

	it("reports a roleless launch instead of defaulting one", async () => {
		await writeProfile("ask", {});
		const result = await runLauncher(fixture, ["ask"], stubEnv());
		expect(result.code).toBe(0);
		const childEnv = await readFile(envOut, "utf8");
		expect(childEnv).not.toMatch(/^PI_MODE=/m);
		expect(result.stderr).toMatch(/pi-profile: role: profile "ask" declares no "mode"/);
		expect(result.stderr).toMatch(/never defaulted/);
	}, 60_000);

	it("reports the builtin default the same way", async () => {
		const result = await runLauncher(fixture, [], stubEnv());
		expect(result.code).toBe(0);
		const childEnv = await readFile(envOut, "utf8");
		expect(childEnv).not.toMatch(/^PI_MODE=/m);
		expect(result.stderr).toMatch(/pi-profile: role: the builtin default profile declares no "mode"/);
	}, 60_000);
});