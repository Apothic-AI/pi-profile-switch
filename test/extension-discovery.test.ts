import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	discoverExtensions,
	discoverImplicitExtensions,
	packageNameFromSource,
	type ImplicitExtensionDiscovery,
} from "../src/extension-discovery.ts";
import { createPiFixture, type PiFixture } from "./helpers/pi-fixture.ts";

let fixture: PiFixture;

beforeEach(async () => {
	fixture = await createPiFixture();
});

afterEach(async () => {
	await rm(fixture.root, { recursive: true, force: true });
});

async function settingsPath(): Promise<string> {
	return path.join(fixture.agentDir, "settings.json");
}

async function readSettings(): Promise<Record<string, unknown>> {
	try {
		return JSON.parse(await readFile(await settingsPath(), "utf8")) as Record<string, unknown>;
	} catch {
		return {};
	}
}

/** Registers package entries in the global settings, the way a user configures
 *  them: discovery reads Pi's settings, not a list handed to it. */
async function addConfiguredPackages(entries: unknown[]): Promise<void> {
	const settings = await readSettings();
	const packages = Array.isArray(settings.packages) ? settings.packages : [];
	await writeFile(await settingsPath(), JSON.stringify({ ...settings, packages: [...packages, ...entries] }));
}

/** Overwrites the configured package entries (used for object-form filters). */
async function setConfiguredPackages(entries: unknown[]): Promise<void> {
	const settings = await readSettings();
	await writeFile(await settingsPath(), JSON.stringify({ ...settings, packages: entries }));
}

/** Creates a fake installed npm package under the fixture's npm root and
 *  configures it, so Pi's own resolver finds it. Declared entries without a
 *  .ts/.js suffix are created as directories holding index.js — the shape a
 *  compiled extension package such as pi-web-access uses. */
async function addPackage(
	name: string,
	options: { extensions?: string[]; version?: string },
): Promise<{ source: string; root: string }> {
	const root = path.join(fixture.agentDir, "npm", "node_modules", ...name.split("/"));
	await mkdir(root, { recursive: true });
	const manifest: Record<string, unknown> = { name, version: options.version ?? "1.0.0" };
	if (options.extensions !== undefined) {
		manifest.pi = { extensions: options.extensions };
		for (const rel of options.extensions) {
			const target = path.join(root, rel);
			await mkdir(path.dirname(target), { recursive: true });
			if (/\.(ts|js)$/.test(rel)) {
				await writeFile(target, "export default function () {}\n");
			} else {
				await mkdir(target, { recursive: true });
				await writeFile(path.join(target, "index.js"), "export default function () {}\n");
			}
		}
	}
	await writeFile(path.join(root, "package.json"), JSON.stringify(manifest));
	const source = `npm:${name}`;
	await addConfiguredPackages([source]);
	return { source, root };
}

async function addLoose(dir: string, name: string): Promise<string> {
	await mkdir(dir, { recursive: true });
	const file = path.join(dir, name);
	await writeFile(file, "export default function () {}\n");
	return file;
}

const EMPTY: ImplicitExtensionDiscovery = { packages: [], local: [], warnings: [] };

describe("packageNameFromSource", () => {
	it("strips prefixes and version specs", () => {
		expect(packageNameFromSource("npm:pi-web-access")).toBe("pi-web-access");
		expect(packageNameFromSource("npm:@janvitos/pi-plan-build")).toBe("@janvitos/pi-plan-build");
		expect(packageNameFromSource("npm:@scope/pkg@1.2.3")).toBe("@scope/pkg");
		expect(packageNameFromSource("npm:pkg@^2.0.0")).toBe("pkg");
		expect(packageNameFromSource("git:https://example.com/x.git")).toBe("https://example.com/x.git");
	});
});

describe("discoverImplicitExtensions", () => {
	it("discovers a package's declared pi.extensions entries", async () => {
		const pkg = await addPackage("pi-web-access", { extensions: ["./index.ts"] });

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.warnings).toEqual([]);
		expect(result.packages).toEqual([
			{
				name: "pi-web-access",
				source: "npm:pi-web-access",
				root: pkg.root,
				entries: [path.join(pkg.root, "index.ts")],
				installed: true,
				declaredPatterns: ["./index.ts"],
				filteredOut: false,
				deliberatelyDisabled: false,
			},
		]);
	});

	it("discovers a directory entry, the shape compiled extension packages declare", async () => {
		// pi-web-access declares "pi": { "extensions": ["./dist"] }; entry
		// enumeration is Pi's, so the built file is what becomes selectable.
		const pkg = await addPackage("pi-web-access", { extensions: ["./dist"] });

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.packages).toEqual([
			{
				name: "pi-web-access",
				source: "npm:pi-web-access",
				root: pkg.root,
				entries: [path.join(pkg.root, "dist", "index.js")],
				installed: true,
				declaredPatterns: ["./dist"],
				filteredOut: false,
				deliberatelyDisabled: false,
			},
		]);
	});

	it("lists every entry of a multi-entry package", async () => {
		const pkg = await addPackage("pi-multi", { extensions: ["./index.ts", "./panel.ts"] });

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.packages[0]?.entries).toEqual([
			path.join(pkg.root, "index.ts"),
			path.join(pkg.root, "panel.ts"),
		]);
	});

	it("honors the object form of a settings package entry", async () => {
		const pkg = await addPackage("pi-multi", { extensions: ["./a.ts", "./b.ts"] });
		await setConfiguredPackages([{ source: "npm:pi-multi", extensions: ["a.ts"] }]);

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.packages[0]?.entries).toEqual([path.join(pkg.root, "a.ts")]);
	});

	it("keeps a package whose entries are all filtered out, without entries", async () => {
		await addPackage("pi-multi", { extensions: ["./a.ts"] });
		await setConfiguredPackages([{ source: "npm:pi-multi", extensions: [] }]);

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.packages.map((pkg) => ({ name: pkg.name, entries: pkg.entries }))).toEqual([
			{ name: "pi-multi", entries: [] },
		]);
	});

	it("carries skills-only and not-installed packages as states, without advertising entries", async () => {
		await addPackage("pi-skills", {});
		await addConfiguredPackages(["npm:pi-ghost", path.join(fixture.root, "absent")]);

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		// Nothing is selectable as an entry: these packages ship no extension.
		expect(result.packages.every((pkg) => pkg.entries.length === 0)).toBe(true);
		// But each must still be answerable, with the state that makes its
		// diagnosis truthful: installed-but-empty is a fact about the package, and
		// not-installed is a fact about the resolver.
		expect(result.packages.map((pkg) => [pkg.name, pkg.installed, pkg.declaredPatterns])).toEqual([
			["pi-skills", true, []],
			["pi-ghost", false, []],
			[path.join(fixture.root, "absent"), false, []],
		]);
	});

	it("carries a package whose declared entry is missing on disk as an empty package", async () => {
		const pkg = await addPackage("pi-partial", { extensions: ["./index.ts"] });
		await rm(path.join(pkg.root, "index.ts"));

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.packages.map((entry) => ({ name: entry.name, entries: entry.entries, declared: entry.declaredPatterns }))).toEqual([
			{ name: "pi-partial", entries: [], declared: ["./index.ts"] },
		]);
	});

	it("falls back to the source-derived name when the manifest has none", async () => {
		const root = path.join(fixture.agentDir, "npm", "node_modules", "pi-noname");
		await mkdir(root, { recursive: true });
		await writeFile(path.join(root, "index.ts"), "export default function () {}\n");
		await writeFile(
			path.join(root, "package.json"),
			JSON.stringify({ version: "1.0.0", pi: { extensions: ["./index.ts"] } }),
		);
		await addConfiguredPackages(["npm:pi-noname"]);

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.packages[0]?.name).toBe("pi-noname");
	});

	it("does not advertise a local source that resolves to a bare directory as an entry", async () => {
		const dir = path.join(fixture.root, "not-a-package");
		await mkdir(dir, { recursive: true });
		await addConfiguredPackages([dir]);

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		// A directory with no manifest and no index file ships nothing, so it
		// offers no selectable entry — but it is still carried as installed, so a
		// profile that names it is told why instead of "unknown extension".
		expect(result.packages.map((pkg) => ({ name: pkg.name, entries: pkg.entries, installed: pkg.installed }))).toEqual([
			{ name: dir, entries: [], installed: true },
		]);
	});

	it("discovers loose files by filename stem, .ts preferred over a .js sibling", async () => {
		const dir = path.join(fixture.agentDir, "extensions");
		const tsFile = await addLoose(dir, "conventions.ts");
		await addLoose(dir, "conventions.js");
		const other = await addLoose(dir, "review-guard.js");

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.local).toEqual([
			{ id: "conventions", entry: tsFile },
			{ id: "review-guard", entry: other },
		]);
		expect(result.warnings.some((warning) => warning.includes("conventions"))).toBe(true);
	});

	it("names a directory-style loose extension after its directory", async () => {
		const dir = path.join(fixture.agentDir, "extensions");
		const entry = await addLoose(path.join(dir, "guards"), "index.ts");

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.local).toEqual([{ id: "guards", entry }]);
	});

	it("leaves dot-files and gitignored files unselectable", async () => {
		const dir = path.join(fixture.agentDir, "extensions");
		const kept = await addLoose(dir, "kept.ts");
		await addLoose(dir, ".hidden.ts");
		await addLoose(dir, "ignored.ts");
		await writeFile(path.join(dir, ".gitignore"), "ignored.ts\n");

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.local).toEqual([{ id: "kept", entry: kept }]);
	});

	it("project loose files override same-stem global ones for trusted projects", async () => {
		await addLoose(path.join(fixture.agentDir, "extensions"), "shared.ts");
		const projectFile = await addLoose(path.join(fixture.cwd, ".pi", "extensions"), "shared.ts");

		const result = await discoverImplicitExtensions({
			cwd: fixture.cwd,
			agentDir: fixture.agentDir,
			projectTrusted: true,
		});

		expect(result.local).toEqual([{ id: "shared", entry: projectFile }]);
	});

	it("never scans the project when it is not trusted", async () => {
		await addLoose(path.join(fixture.cwd, ".pi", "extensions"), "secret.ts");
		const projectRoot = path.join(fixture.cwd, ".pi", "npm", "node_modules", "pi-project");
		await mkdir(projectRoot, { recursive: true });
		await writeFile(path.join(projectRoot, "index.ts"), "export default function () {}\n");
		await writeFile(
			path.join(projectRoot, "package.json"),
			JSON.stringify({ name: "pi-project", version: "1.0.0", pi: { extensions: ["./index.ts"] } }),
		);
		await writeFile(
			path.join(fixture.cwd, ".pi", "settings.json"),
			JSON.stringify({ packages: ["npm:pi-project"] }),
		);

		const result = await discoverImplicitExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		expect(result.local).toEqual([]);
		expect(result.packages).toEqual([]);
	});

	it("excludes trusted project packages, which global-scope settings cannot reference", async () => {
		const pkg = await addPackage("pi-user", { extensions: ["./index.ts"] });
		const projectRoot = path.join(fixture.cwd, ".pi", "npm", "node_modules", "pi-project");
		await mkdir(projectRoot, { recursive: true });
		await writeFile(path.join(projectRoot, "index.ts"), "export default function () {}\n");
		await writeFile(
			path.join(projectRoot, "package.json"),
			JSON.stringify({ name: "pi-project", version: "1.0.0", pi: { extensions: ["./index.ts"] } }),
		);
		await writeFile(
			path.join(fixture.cwd, ".pi", "settings.json"),
			JSON.stringify({ packages: ["npm:pi-project"] }),
		);

		const result = await discoverImplicitExtensions({
			cwd: fixture.cwd,
			agentDir: fixture.agentDir,
			projectTrusted: true,
		});

		expect(result.packages.map((entry) => entry.name)).toEqual(["pi-user"]);
		expect(result.packages[0]?.root).toBe(pkg.root);
	});

	it("an empty discovery result is a valid input", () => {
		expect(EMPTY.packages).toEqual([]);
	});
});

describe("DiscoveredExtensions (pure discovery & selection)", () => {
	it("selects extensions by package name, alias, and loose file stem", async () => {
		await addPackage("pi-web-access", { extensions: ["./index.ts"] });
		await addLoose(path.join(fixture.agentDir, "extensions"), "conventions.ts");

		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const selection = await extensions.select(["pi-web-access", "conventions"]);
		expect(selection.unmatched).toEqual([]);
		expect(selection.entries.map((e) => e.id).sort()).toEqual(["conventions", "pi-web-access"]);

		// Also selectable by source alias
		const aliasSelection = await extensions.select(["npm:pi-web-access"]);
		expect(aliasSelection.entries.map((e) => e.id)).toEqual(["pi-web-access"]);
	});

	it("selects a directory-declared package entry", async () => {
		const pkg = await addPackage("pi-web-access", { extensions: ["./dist"] });
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const selection = await extensions.select(["pi-web-access"]);

		expect(selection.entries).toEqual([
			{
				id: "pi-web-access",
				entry: path.join(pkg.root, "dist", "index.js"),
				packageName: "pi-web-access",
				origin: "package",
			},
		]);
	});

	it("reports a package whose settings filter disables every entry", async () => {
		await addPackage("pi-multi", { extensions: ["./a.ts"] });
		// A non-empty filter that matches nothing: the filter was meant to select
		// something and did not. Distinct from an explicit `extensions: []`, which
		// Pi defines as a deliberate switch-off.
		await setConfiguredPackages([{ source: "npm:pi-multi", extensions: ["missing.ts"] }]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const result = await extensions.select(["pi-multi"]);
		expect(result.entries).toEqual([]);
		// The package declares an entry and it exists on disk; a settings filter
		// removed it. Naming the package as the cause would send the reader to the
		// wrong file — the pi-beads-extension incident.
		expect(result.diagnostics?.[0].code).toBe("filtered-by-settings");
		expect(result.diagnostics?.[0].message).toMatch(/filtered out by this package's settings entry/);
	});

	it("stays silent for an explicit empty extensions list, which is a deliberate disable", async () => {
		await addPackage("pi-off", { extensions: ["./a.ts"] });
		// Pi's `applyPackageFilter` treats `userPatterns.length === 0` as "disable
		// every resource of this type" — the documented switch-off, not a broken
		// filter. Warning on a chosen state teaches lanes to ignore the warnings that
		// name real faults (pi-thinking-fold's `extensions: []`), so this reports
		// nothing at all: silence is the accurate statement about intent.
		await setConfiguredPackages([{ source: "npm:pi-off", extensions: [] }]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const result = await extensions.select(["pi-off"]);
		expect(result.entries).toEqual([]);
		expect(result.diagnostics ?? []).toEqual([]);
	});

	it("does not read a generated instance's derived empty list as intent", async () => {
		// pi-profile's generator writes `rewritten.extensions =
		// packageExtensions.get(source) ?? []`, so inside a per-launch instance an
		// empty list is *derived* — it records that discovery enabled nothing, not
		// that anyone chose to disable the package. Reading it as deliberate would
		// relabel the pi-beads-extension `"./src/index.ts"` fault as "not a fault",
		// which is precisely the false negative this diagnostic exists to prevent.
		const pkg = await addPackage("pi-beads", { extensions: ["./src/index.ts"] });
		const instanceDir = path.join(fixture.profileSwitchDir, "instances", "launch-test");
		await mkdir(instanceDir, { recursive: true });
		// A real instance symlinks the npm root from the real agent dir rather than
		// copying it, so mirror that here — otherwise the package is not installed
		// from the instance's point of view and never reaches discovery at all.
		await symlink(path.join(fixture.agentDir, "npm"), path.join(instanceDir, "npm"));
		await writeFile(
			path.join(instanceDir, "settings.json"),
			JSON.stringify({
				packages: [{ source: "npm:pi-beads", extensions: [], prompts: ["./prompts/*.md"] }],
			}),
		);
		expect(pkg.root).toContain("pi-beads");

		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: instanceDir });
		const result = await extensions.select(["pi-beads"]);

		expect(result.entries).toEqual([]);
		// The point: silence is reserved for an authored empty list. A derived list must
		// fall through to the filter diagnosis, which names the `./` prefix as the cause.
		expect(result.diagnostics?.[0].code).toBe("filtered-by-settings");
	});

	it("selects multi-entry packages as a whole and by individual entry", async () => {
		await addPackage("multi-ext", { extensions: ["./a.ts", "./b.ts"] });
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const all = await extensions.select(["multi-ext"]);
		expect(all.entries.map((e) => e.id).sort()).toEqual(["multi-ext:a.ts", "multi-ext:b.ts"]);

		const single = await extensions.select(["multi-ext:a.ts"]);
		expect(single.entries.map((e) => e.id)).toEqual(["multi-ext:a.ts"]);
	});

	it("expands glob patterns and records unmatched globs", async () => {
		await addPackage("pi-web-access", { extensions: ["./index.ts"] });
		await addLoose(path.join(fixture.agentDir, "extensions"), "pi-guard.ts");
		await addLoose(path.join(fixture.agentDir, "extensions"), "other.ts");

		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const selection = await extensions.select(["pi-*", "nonexistent-*"]);
		expect(selection.entries.map((e) => e.id).sort()).toEqual(["pi-guard", "pi-web-access"]);
		expect(selection.unmatched).toEqual(["nonexistent-*"]);
	});

	it("negative extension globs exclude only matching ids after positive selection", async () => {
		await addPackage("@99percentpeople/pi-thinking-fold", { extensions: ["./index.ts"] });
		await addPackage("pi-beads-extension", { extensions: ["./src/index.ts"] });
		await addLoose(path.join(fixture.agentDir, "extensions"), "pi-core-tps-stats.ts");
		await addLoose(path.join(fixture.agentDir, "extensions"), "ordinary-tool.ts");

		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
		const selected = await extensions.select(["**/*", "!**/*pi-core-tps-stats*"]);

		expect(selected.entries.map((entry) => entry.id).sort()).toEqual([
			"@99percentpeople/pi-thinking-fold",
			"ordinary-tool",
			"pi-beads-extension",
		]);
		expect(selected.unmatched).toEqual([]);
		expect(selected.diagnostics).toBeUndefined();
	});

	it("negative-only extension declarations retain all nonmatching discoveries", async () => {
		await addPackage("pi-beads-extension", { extensions: ["./src/index.ts"] });
		await addLoose(path.join(fixture.agentDir, "extensions"), "pi-core-tps-stats.ts");
		await addLoose(path.join(fixture.agentDir, "extensions"), "ordinary-tool.ts");
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const selected = await extensions.select(["!**/*pi-core-tps-stats*"]);

		expect(selected.entries.map((entry) => entry.id).sort()).toEqual(["ordinary-tool", "pi-beads-extension"]);
		expect(selected.unmatched).toEqual([]);
		expect(selected.diagnostics).toBeUndefined();
	});

	it("resolves absolute paths directly, diagnosing relative and missing ones", async () => {
		const absFile = await addLoose(path.join(fixture.root, "external"), "custom.ts");
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const selection = await extensions.select([absFile]);
		expect(selection.entries).toEqual([{ id: absFile, entry: absFile, origin: "path" }]);

		const relative = await extensions.select(["./relative/path.ts"]);
		expect(relative.entries).toEqual([]);
		expect(relative.diagnostics?.[0].message).toContain("relative path");
		const missing = await extensions.select(["/nonexistent/ext.ts"]);
		expect(missing.entries).toEqual([]);
		expect(missing.diagnostics?.[0].message).toContain("extension path not found");
	});

	it("diagnoses unknown literals with candidates and available near-miss hints", async () => {
		await addPackage("pi-web-access", { extensions: ["./index.ts"] });
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
		const result = await extensions.select(["web-access"]);
		expect(result.entries).toEqual([]);
		const message = result.diagnostics?.[0].message;
		expect(message).toContain("unknown extension");
		expect(message).toContain("pi-web-access");
		expect(message).toContain('did you mean "pi-web-access"');
		expect(message).not.toContain("resources.json");
	});

	it("resolves local file over package name collision, keeping package selectable by source", async () => {
		await addPackage("my-tool", { extensions: ["./index.ts"] });
		const localFile = await addLoose(path.join(fixture.agentDir, "extensions"), "my-tool.ts");

		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
		expect(extensions.warnings().some((w) => w.includes("my-tool"))).toBe(true);

		const localSelection = await extensions.select(["my-tool"]);
		expect(localSelection.entries).toEqual([{ id: "my-tool", entry: localFile, origin: "local" }]);

		const pkgSelection = await extensions.select(["npm:my-tool"]);
		expect(pkgSelection.entries[0]?.entry).toContain("node_modules");
	});
});


describe("local extension reference diagnostics", () => {
	it("continues past every expected reference failure without guessing a relative base", async () => {
		await addPackage("empty-package", { extensions: ["./a.ts"] });
		await setConfiguredPackages([{ source: "npm:empty-package", extensions: [] }]);
		const file = await addLoose(path.join(fixture.root, "external"), "kept.ts");
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
		const missing = path.join(fixture.root, "absent.ts");
		const result = await extensions.select(["ghost", "relative.ts", "relative/path.ts", "../relative.ts", missing, "empty-package", "zero-*", file]);
		expect(result.entries).toEqual([{ id: file, entry: file, origin: "path" }]);
		expect(result.unmatched).toEqual(["zero-*"]);
		// `empty-package` is absent by design: its settings entry declares an explicit
		// empty list, which is a chosen switch-off rather than a failure, so it emits no
		// diagnostic. It must still not fall through to the relative-base guess below.
		expect(result.diagnostics?.map((issue) => issue.reference)).toEqual(["ghost", "relative.ts", "relative/path.ts", "../relative.ts", missing, "zero-*"]);
		for (const issue of result.diagnostics ?? []) {
			expect(issue.kind).toBe("extension");
			expect(issue.message).toContain("not loaded");
		}
		expect(result.diagnostics?.find((issue) => issue.reference === missing)?.filePath).toBe(missing);
	});

	it("retries a missing path without mutating its references", async () => {
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
		const file = path.join(fixture.root, "future.ts");
		const refs = [file];
		expect((await extensions.select(refs)).entries).toEqual([]);
		await writeFile(file, 'throw new Error("must not execute")');
		expect((await extensions.select(refs)).entries).toEqual([{ id: file, entry: file, origin: "path" }]);
		expect(refs).toEqual([file]);
	});

	it("diagnoses glob-selected packages with no usable entries while retaining usable matches", async () => {
		await addPackage("pi-empty", { extensions: ["./a.ts"] });
		await addPackage("pi-usable", { extensions: ["./b.ts"] });
		await setConfiguredPackages([{ source: "npm:pi-empty", extensions: ["missing.ts"] }, "npm:pi-usable"]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
		const result = await extensions.select(["pi-*"]);
		expect(result.entries.map((entry) => entry.id)).toEqual(["pi-usable"]);
		expect(result.diagnostics).toContainEqual(
			expect.objectContaining({ code: "filtered-by-settings", reference: "pi-*", message: expect.stringContaining("pi-empty") }),
		);
	});

	it("names the filter as the cause when a dot-slash-prefixed settings entry matches nothing", async () => {
		// The real incident: a declared `./src/index.ts` filter never matches Pi's
		// package-root-relative paths, so the package resolved no entries and the
		// diagnostic blamed the package instead of the filter.
		await addPackage("pi-dotprefixed", { extensions: ["./a.ts"] });
		await setConfiguredPackages([{ source: "npm:pi-dotprefixed", extensions: ["./a.ts"] }]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const result = await extensions.select(["pi-dotprefixed"]);
		expect(result.entries).toEqual([]);
		expect(result.diagnostics?.[0].code).toBe("filtered-by-settings");
		expect(result.diagnostics?.[0].message).toContain("\"./\"-prefixed path never matches");
	});

	it("does not hide unexpected stat failures as missing references", async () => {
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });
		const file = path.join(fixture.root, "loop.ts");
		await symlink(file, file);
		await expect(extensions.select([file])).rejects.toMatchObject({ code: "ELOOP" });
	});
});

// swarm-iq2. "This package is empty" and "I could not resolve this entry" were
// one line, one code, one remedy. Each case below asserts the code AND the
// evidence in the message, because a distinct code that still says "declares no
// extension entries" about an uninstalled package would keep the old confusion.
describe("package state diagnostics: one fact, one code (swarm-iq2)", () => {
	it("reports an installed package that declares no extensions as empty-package", async () => {
		await addPackage("pi-hollow", {});
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const result = await extensions.select(["pi-hollow"]);

		expect(result.entries).toEqual([]);
		expect(result.diagnostics).toHaveLength(1);
		const diagnostic = result.diagnostics?.[0];
		expect(diagnostic?.code).toBe("empty-package");
		expect(diagnostic?.message).toContain('package "pi-hollow" is installed at');
		expect(diagnostic?.message).toContain('declares no "pi.extensions" entries');
		// The package is installed, so nothing may say the resolver failed to find it.
		expect(diagnostic?.message).not.toContain("unknown extension");
		expect(diagnostic?.message).not.toContain("not installed");
	});

	it("reports declared entries that exist nowhere on disk as empty-package, naming the patterns", async () => {
		const pkg = await addPackage("pi-partial", { extensions: ["./index.ts"] });
		await rm(path.join(pkg.root, "index.ts"));
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const result = await extensions.select(["pi-partial"]);

		const diagnostic = result.diagnostics?.[0];
		expect(diagnostic?.code).toBe("empty-package");
		// What it declared is the evidence a reader needs; "declares nothing"
		// would be false here.
		expect(diagnostic?.message).toContain("./index.ts");
		expect(diagnostic?.message).toContain("none of its declared extension entries exist");
	});

	it("reports a configured package that was never installed as not-installed, not as empty", async () => {
		await addConfiguredPackages(["npm:pi-ghost"]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		for (const reference of ["pi-ghost", "npm:pi-ghost"]) {
			const result = await extensions.select([reference]);
			const diagnostic = result.diagnostics?.[0];
			expect(diagnostic?.code).toBe("not-installed");
			expect(diagnostic?.message).toContain("is configured");
			expect(diagnostic?.message).toContain("not installed on disk");
			// The whole point: an unresolved entry must not read as an empty package.
			expect(diagnostic?.message).not.toContain("declares no");
			expect(diagnostic?.message).not.toContain("is installed at");
		}
	});

	it("reports a reference nothing configures as unknown-reference", async () => {
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const result = await extensions.select(["pi-nobody-configured-this"]);

		expect(result.diagnostics?.[0].code).toBe("unknown-reference");
		expect(result.diagnostics?.[0].message).toContain("unknown extension");
	});

	it("control: the four states stay four codes, and none of the unresolved ones passes as empty", async () => {
		await addPackage("pi-hollow", {});
		await addConfiguredPackages(["npm:pi-ghost"]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const codes = new Map<string, string>();
		for (const reference of ["pi-hollow", "pi-ghost", "pi-nobody-configured-this"]) {
			const result = await extensions.select([reference]);
			expect(result.entries).toEqual([]);
			expect(result.diagnostics).toHaveLength(1);
			codes.set(reference, result.diagnostics?.[0].code ?? "<none>");
		}
		// `filtered-by-settings` is the fourth state and is covered above; the four
		// must be pairwise distinct, which is what stops one fact reading as another.
		expect(new Set(codes.values()).size).toBe(3);
		expect([...codes.values()]).toEqual(["empty-package", "not-installed", "unknown-reference"]);
	});

	it("an exclusion-only glob reports a filtered-out entry but not a package that ships nothing", async () => {
		// The observed startup noise: profiles declare `!**/*pi-core-tps-stats*`,
		// which minimatch reads as "everything except that name", so every
		// entryless package in the agent dir could be diagnosed as if the profile
		// had asked for it. An exclusion-only selection carries everything else,
		// so a package with nothing to load loses nothing — while a package whose
		// shipped entry a filter removed does lose behaviour, and stays reported.
		await addPackage("pi-hollow", {});
		await addPackage("pi-live", { extensions: ["./index.ts"] });
		await addPackage("pi-filtered", { extensions: ["./index.ts"] });
		await setConfiguredPackages([
			"npm:pi-hollow",
			"npm:pi-live",
			{ source: "npm:pi-filtered", extensions: ["missing.ts"] },
		]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const negated = await extensions.select(["!**/*pi-excluded*"]);
		expect(negated.diagnostics?.map((issue) => [issue.code, issue.message.includes("pi-filtered")])).toEqual([
			["filtered-by-settings", true],
		]);
		expect(negated.diagnostics?.some((issue) => issue.message.includes("pi-hollow"))).toBe(false);
		// Selection is untouched: the non-excluded entry is still taken.
		expect(negated.entries.map((entry) => entry.id)).toEqual(["pi-live"]);

		// Positive control: naming the family diagnoses both states, so the
		// exclusion rule narrows which packages are reported, never which facts.
		const positive = await extensions.select(["pi-*"]);
		expect(positive.diagnostics).toContainEqual(
			expect.objectContaining({ code: "empty-package", reference: "pi-*", message: expect.stringContaining("pi-hollow") }),
		);
		expect(positive.diagnostics).toContainEqual(
			expect.objectContaining({ code: "filtered-by-settings", reference: "pi-*", message: expect.stringContaining("pi-filtered") }),
		);
	});

	it("a mixed positive selection reports a filtered-out package the exclusion does not name", async () => {
		// The mixed case is the one that was broken: the exclusion subtracted nothing,
		// so the selection carried the forbidden entry. Its diagnostics must still be
		// the exclusion's, not a side effect of minimatch reading `!pat` as a
		// complement that adds every other name.
		await addPackage("pi-live", { extensions: ["./index.ts"] });
		await addPackage("pi-filtered", { extensions: ["./index.ts"] });
		await setConfiguredPackages(["npm:pi-live", { source: "npm:pi-filtered", extensions: ["missing.ts"] }]);
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const mixed = await extensions.select(["pi-*", "!**/*pi-other*"]);
		expect(mixed.entries.map((entry) => entry.id)).toEqual(["pi-live"]);
		expect(mixed.diagnostics?.map((issue) => [issue.code, issue.message.includes("pi-filtered")])).toEqual([
			["filtered-by-settings", true],
		]);

		// Naming the package's own family removes it from the base and from the
		// report alike: an exclusion is a decision, not a fault to keep warning about.
		const excluded = await extensions.select(["pi-*", "!**/*pi-filtered*"]);
		expect(excluded.entries.map((entry) => entry.id)).toEqual(["pi-live"]);
		expect(excluded.diagnostics ?? []).toEqual([]);
	});
});

describe("selection provenance callback (FT54 S2 §3.2)", () => {
	it("reports the producing reference for every accepted entry, without changing the selection", async () => {
		await addPackage("pi-web-access", { extensions: ["./index.ts"] });
		await addLoose(path.join(fixture.agentDir, "extensions"), "conventions.ts");
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const plain = await extensions.select(["pi-web-access", "conventions"]);
		const seen: Array<{ entryPath: string; id: string; reference: string }> = [];
		const traced = await extensions.select(["pi-web-access", "conventions"], {
			onSelect: (entryPath, id, reference) => seen.push({ entryPath, id, reference }),
		});

		// Selection semantics are untouched; the callback is presentation only.
		expect(traced.entries).toEqual(plain.entries);
		expect(seen.map((entry) => entry.reference).sort()).toEqual(["conventions", "pi-web-access"]);
		for (const entry of seen) {
			expect(traced.entries.some((selected) => selected.entry === entry.entryPath && selected.id === entry.id)).toBe(true);
		}
	});

	it("fires once per matching reference so an overlapping glob and literal must be unioned", async () => {
		await addPackage("pi-web-access", { extensions: ["./index.ts"] });
		const localFile = await addLoose(path.join(fixture.agentDir, "extensions"), "pi-guard.ts");
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const seen: Array<{ entryPath: string; reference: string }> = [];
		const selection = await extensions.select(["pi-*", "pi-guard"], {
			onSelect: (entryPath, _id, reference) => seen.push({ entryPath, reference }),
		});

		// One selected identity, two callbacks: the count is not an expansion count.
		expect(selection.entries.map((entry) => entry.id).sort()).toEqual(["pi-guard", "pi-web-access"]);
		expect(seen.filter((entry) => entry.entryPath === localFile).map((entry) => entry.reference).sort()).toEqual([
			"pi-*",
			"pi-guard",
		]);
	});

	it("keeps identifier-colliding entries distinct because the key is the resolved entry path", async () => {
		await addPackage("my-tool", { extensions: ["./index.ts"] });
		const localFile = await addLoose(path.join(fixture.agentDir, "extensions"), "my-tool.ts");
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const seen: Array<{ entryPath: string; id: string; reference: string }> = [];
		const selection = await extensions.select(["npm:my-tool", "my-tool"], {
			onSelect: (entryPath, id, reference) => seen.push({ entryPath, id, reference }),
		});

		// Same identifier, two different entries: an id-keyed map would merge them.
		expect(selection.entries.map((entry) => entry.id)).toEqual(["my-tool", "my-tool"]);
		const paths = new Set(selection.entries.map((entry) => entry.entry));
		expect(paths.size).toBe(2);
		expect(seen.some((entry) => entry.entryPath === localFile && entry.reference === "my-tool")).toBe(true);
		expect(new Set(seen.map((entry) => entry.entryPath)).size).toBe(2);
	});

	it("never reports an excluded entry as a contributor", async () => {
		// Provenance is a statement about the selection that shipped: if an entry is
		// subtracted, the trace must not claim a reference produced it.
		await addPackage("pi-web-access", { extensions: ["./index.ts"] });
		const excludedFile = await addLoose(path.join(fixture.agentDir, "extensions"), "pi-core-tps-stats.ts");
		const keptFile = await addLoose(path.join(fixture.agentDir, "extensions"), "ordinary-tool.ts");
		const extensions = await discoverExtensions({ cwd: fixture.cwd, agentDir: fixture.agentDir });

		const seen: string[] = [];
		const selection = await extensions.select(["**/*", "!**/*pi-core-tps-stats*"], {
			onSelect: (entryPath) => seen.push(entryPath),
		});

		expect(selection.entries.map((entry) => entry.id).sort()).toEqual(["ordinary-tool", "pi-web-access"]);
		expect(seen).toContain(keptFile);
		expect(seen).not.toContain(excludedFile);
	});
});
