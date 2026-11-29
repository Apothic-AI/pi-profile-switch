/**
 * Harness-aware `defaultModel`: a plain string (legacy) or a per-harness map.
 *
 * The map exists because the two harnesses spell the same model differently, and
 * one spelling is invalid for the other. Measured against Droid 1.23.0 (asking the
 * binary, not reading a doc):
 *
 *   $ droid exec --list-tools -m claude-haiku-5.5
 *   Invalid model: claude-haiku-5.5
 *   Available built-in models: …, claude-haiku-5-5, …
 *
 * Pi's id is `claude-haiku-5.5`; Droid's is `claude-haiku-5-5`. This suite pins the
 * Pi half of the rule: the map is accepted and validated, Pi resolves the `pi`
 * entry (falling back to a legacy string), and — the failure this change must not
 * introduce — a map never reaches `settings.defaultModel`, which is always the
 * resolved string. The Droid half is asserted in `src/droid-fleet/test`.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PI_HARNESS, parseProfileDefinition, resolveModel, type ProfileDefinition } from "../src/profile-catalog.ts";
import { composeProfileDefinitions } from "../src/profile-composition.ts";
import { generateRuntimeDir } from "../src/settings-generator.ts";
import { createPiFixture, type PiFixture } from "./helpers/pi-fixture.ts";
import { resolveModelProfileInNode } from "./helpers/model-profile-runner.ts";

const PI_ID = "deepseek-v4.1-flash-1017";
const DROID_ID = "claude-haiku-5-5";
const DOTTED_ID = "claude-haiku-5.5";
const PROVIDER = "subrouter-deepseek-flash";

let fixture: PiFixture;
let savedHome: string | undefined;

beforeEach(async () => {
	fixture = await createPiFixture();
	savedHome = process.env.HOME;
	process.env.HOME = fixture.root;
});

afterEach(async () => {
	process.env.HOME = savedHome;
	await (await import("node:fs/promises")).rm(fixture.root, { recursive: true, force: true });
});

async function planFor(definition: ProfileDefinition) {
	// Through the real resolver under Node: vitest's SSR `import.meta` has no
	// `resolve()`, and a definition that declares a thinking level exercises the
	// native predicate the resolver imports.
	return resolveModelProfileInNode(definition);
}

async function settingsFor(definition: ProfileDefinition): Promise<Record<string, unknown>> {
	const plan = await planFor(definition);
	const { runtimeDir } = await generateRuntimeDir(plan, { agentDir: fixture.agentDir });
	return JSON.parse(await readFile(path.join(runtimeDir, "settings.json"), "utf8")) as Record<string, unknown>;
}

describe("resolveModel: one rule, two harnesses", () => {
	it("a plain string is the legacy form and applies to every harness", () => {
		expect(resolveModel({ defaultModel: "x" }, "droid")).toBe("x");
		expect(resolveModel({ defaultModel: "x" }, PI_HARNESS)).toBe("x");
		expect(resolveModel({ defaultModel: "x" }, "agy")).toBe("x");
	});

	it("a map resolves its own harness entry: pi gets pi, droid gets droid", () => {
		const definition = { defaultModel: { pi: "p", droid: "d" } };
		expect(resolveModel(definition, PI_HARNESS)).toBe("p");
		expect(resolveModel(definition, "droid")).toBe("d");
	});

	it("a map with only pi falls back to pi for every other harness", () => {
		const definition = { defaultModel: { pi: "p" } };
		expect(resolveModel(definition, "droid")).toBe("p");
		expect(resolveModel(definition, "agy")).toBe("p");
	});

	it("a map with neither the harness nor pi resolves nothing", () => {
		expect(resolveModel({ defaultModel: { droid: "d" } }, PI_HARNESS)).toBeUndefined();
		expect(resolveModel({}, "droid")).toBeUndefined();
		expect(resolveModel({ defaultModel: {} }, "droid")).toBeUndefined();
	});

	it("never resolves a prototype key as a model id", () => {
		expect(resolveModel({ defaultModel: {} }, "toString")).toBeUndefined();
		expect(resolveModel({ defaultModel: { pi: "p" } }, "constructor")).toBe("p");
	});

	it("does not normalise one harness's spelling into the other's", () => {
		expect(resolveModel({ defaultModel: { pi: DOTTED_ID, droid: DROID_ID } }, PI_HARNESS)).toBe(DOTTED_ID);
		expect(resolveModel({ defaultModel: { pi: DOTTED_ID, droid: DROID_ID } }, "droid")).toBe(DROID_ID);
	});
});

describe("parseProfileDefinition: defaultModel shapes", () => {
	it("keeps the legacy string form unchanged", () => {
		expect(parseProfileDefinition("legacy", { defaultModel: PI_ID }).defaultModel).toBe(PI_ID);
	});

	it("accepts the map form verbatim", () => {
		const parsed = parseProfileDefinition("mapped", { defaultModel: { pi: PI_ID, droid: DROID_ID } });
		expect(parsed.defaultModel).toEqual({ pi: PI_ID, droid: DROID_ID });
	});

	it("rejects a non-string, non-object declaration, naming the profile and the field", () => {
		for (const value of [42, true, null, ["a"]]) {
			expect(() => parseProfileDefinition("broken", { defaultModel: value }, "/profiles/broken.json")).toThrow(
				/profiles\/broken\.json: profile "broken": "defaultModel" must be a model id string or an object/,
			);
		}
	});

	it("rejects a non-string map value, naming the harness entry", () => {
		expect(() => parseProfileDefinition("broken", { defaultModel: { droid: 42 } }, "/profiles/broken.json")).toThrow(
			/defaultModel\.droid" must be a model id string/,
		);
	});

	it("rejects an empty harness key", () => {
		expect(() => parseProfileDefinition("broken", { defaultModel: { "": PI_ID } })).toThrow(/empty harness key/);
	});

	it("does not warn about the map as an unknown field", () => {
		const warnings: string[] = [];
		parseProfileDefinition("mapped", { defaultModel: { pi: PI_ID } }, undefined, (warning) => warnings.push(warning));
		expect(warnings).toEqual([]);
	});
});

describe("composition: defaultModel is a whole-field override", () => {
	const GLOBAL_PATH = "/home/user/.pi-profile-switch/profiles/review.json";
	const PROJECT_PATH = "/work/.pi/profiles/review.json";
	const compose = (global: ProfileDefinition, project: ProfileDefinition) =>
		composeProfileDefinitions(global, project, { globalPath: GLOBAL_PATH, projectPath: PROJECT_PATH });

	it("inherits the base map when the project does not declare one", () => {
		const result = compose({ defaultModel: { pi: PI_ID, droid: DROID_ID } }, { promptStrategy: "append" });
		expect(result.definition.defaultModel).toEqual({ pi: PI_ID, droid: DROID_ID });
	});

	it("replaces the base map instead of merging harness keys", () => {
		const result = compose(
			{ defaultModel: { pi: PI_ID, droid: DROID_ID } },
			{ promptStrategy: "append", defaultModel: { pi: "project-pi" } },
		);
		expect(result.definition.defaultModel).toEqual({ pi: "project-pi" });
	});
});

describe("resolver gating: Pi reads the resolved pi model, never the declaration", () => {
	it("resolves a map-only profile whose pi entry is a string", async () => {
		const plan = await planFor({ defaultProvider: PROVIDER, defaultModel: { pi: PI_ID, droid: DROID_ID } });
		expect(plan.model).toEqual({ provider: PROVIDER, id: PI_ID });
		expect(typeof plan.model?.id).toBe("string");
	});

	it("keeps the provider requirement for Pi", async () => {
		const plan = await planFor({ defaultModel: { pi: PI_ID } });
		expect(plan.model).toBeUndefined();
	});

	it("does not treat the droid entry as the Pi model", async () => {
		const plan = await planFor({ defaultProvider: PROVIDER, defaultModel: { droid: DROID_ID } });
		expect(plan.model).toBeUndefined();
	});

	it("carries the thinking level with a map-declared model", async () => {
		const plan = await planFor({
			defaultProvider: PROVIDER,
			defaultModel: { pi: PI_ID, droid: DROID_ID },
			defaultThinkingLevel: "high",
		});
		expect(plan.model).toEqual({ provider: PROVIDER, id: PI_ID, thinkingLevel: "high" });
	});
});

describe("generated Pi settings: a map never reaches settings.defaultModel", () => {
	it("writes the resolved pi id as a string", async () => {
		const settings = await settingsFor({
			defaultProvider: PROVIDER,
			defaultModel: { pi: PI_ID, droid: DROID_ID },
			defaultThinkingLevel: "high",
		});
		expect(typeof settings.defaultModel).toBe("string");
		expect(settings.defaultModel).toBe(PI_ID);
		expect(settings.defaultProvider).toBe(PROVIDER);
		expect(settings.defaultThinkingLevel).toBe("high");
	});

	it("keeps the legacy string form producing the same settings", async () => {
		const settings = await settingsFor({ defaultProvider: PROVIDER, defaultModel: PI_ID, defaultThinkingLevel: "high" });
		expect(settings.defaultModel).toBe(PI_ID);
	});

	it("never leaks another harness's id into the instance settings", async () => {
		const settings = await settingsFor({ defaultProvider: PROVIDER, defaultModel: { pi: PI_ID, droid: DROID_ID } });
		expect(JSON.stringify(settings)).not.toContain(DROID_ID);
	});
});
