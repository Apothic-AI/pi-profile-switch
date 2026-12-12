import { describe, expect, it } from "vitest";

import { buildPiArgs } from "../src/launcher/spawn.ts";

describe("buildPiArgs", () => {
	it("loads the pi-profile extension and forwards user args verbatim", () => {
		const args = buildPiArgs({ piArgs: ["--mode", "rpc", "--continue"], trustOverride: undefined });
		expect(args[0]).toBe("-e");
		expect(args[1]).toContain("extensions/pi-profile/index.ts");
		expect(args.slice(2)).toEqual(["--mode", "rpc", "--continue"]);
	});

	it("re-applies a recorded --approve to the spawned pi", () => {
		const args = buildPiArgs({ piArgs: [], trustOverride: true });
		expect(args).toContain("--approve");
	});

	it("re-applies a recorded --no-approve", () => {
		const args = buildPiArgs({ piArgs: ["--mode", "rpc"], trustOverride: false });
		expect(args).toEqual(["-e", expect.any(String), "--no-approve", "--mode", "rpc"]);
	});

	it("injects the profile model ahead of a resume flag so it beats the recorded session model (swarm-prmho)", () => {
		const args = buildPiArgs({
			piArgs: ["--session", "/sessions/recorded.jsonl"],
			trustOverride: undefined,
			profileModel: { provider: "profile-provider", id: "profile-model", thinkingLevel: "high" },
		});
		expect(args.slice(2)).toEqual([
			"--model", "profile-provider/profile-model", "--thinking", "high",
			"--session", "/sessions/recorded.jsonl",
		]);
	});

	it("injects the profile model on --continue, --fork, --session-id and --resume too (swarm-prmho)", () => {
		const profileModel = { provider: "profile-provider", id: "profile-model" };
		for (const piArgs of [["--continue"], ["-c"], ["--fork", "/sessions/recorded.jsonl"], ["--session-id", "abc"], ["--resume"]]) {
			const args = buildPiArgs({ piArgs, trustOverride: undefined, profileModel });
			expect(args.slice(2)).toEqual(["--model", "profile-provider/profile-model", ...piArgs]);
		}
	});

	it("never overrides an explicit --model/--provider, and never injects without a resume or without a profile model (swarm-prmho)", () => {
		const profileModel = { provider: "profile-provider", id: "profile-model" };
		expect(buildPiArgs({ piArgs: ["--session", "s.jsonl", "--model", "explicit/model"], trustOverride: undefined, profileModel }).slice(2))
			.toEqual(["--session", "s.jsonl", "--model", "explicit/model"]);
		expect(buildPiArgs({ piArgs: ["--provider", "explicit-provider", "--session", "s.jsonl"], trustOverride: undefined, profileModel }).slice(2))
			.toEqual(["--provider", "explicit-provider", "--session", "s.jsonl"]);
		// Fresh and ephemeral launches keep the settings/scope path.
		expect(buildPiArgs({ piArgs: [], trustOverride: undefined, profileModel }).slice(2)).toEqual([]);
		expect(buildPiArgs({ piArgs: ["--no-session", "--session", "s.jsonl"], trustOverride: undefined, profileModel }).slice(2))
			.toEqual(["--no-session", "--session", "s.jsonl"]);
		expect(buildPiArgs({ piArgs: ["--", "--session", "s.jsonl"], trustOverride: undefined, profileModel }).slice(2))
			.toEqual(["--", "--session", "s.jsonl"]);
	});

	it("preserveRecordedModel opts back into the recorded session model (swarm-prmho)", () => {
		const args = buildPiArgs({
			piArgs: ["--session", "/sessions/recorded.jsonl"],
			trustOverride: undefined,
			profileModel: { provider: "profile-provider", id: "profile-model" },
			preserveRecordedModel: true,
		});
		expect(args.slice(2)).toEqual(["--session", "/sessions/recorded.jsonl"]);
	});
});
