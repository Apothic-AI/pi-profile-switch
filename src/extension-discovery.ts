/**
 * ExtensionDiscovery: implicit, read-only discovery of selectable extensions
 * (ADR-0007/0008), so profiles can reference extensions without any
 * registration step.
 *
 * Two implicit sources, both resolved by Pi itself:
 * - Configured packages: `DefaultPackageManager.resolve()` expands each
 *   package's `package.json#pi.extensions` (files, directories, globs, the
 *   package's own `+`/`-`/`!` filters, `.gitignore` rules) exactly like the
 *   spawned pi does at startup. The package name — or an alias such as the
 *   `npm:` source string — is the profile-facing reference.
 * - Loose extension files: `<agentDir>/extensions/**` and, for trusted
 *   projects, `<projectDir>/.pi/extensions/**`, referenced by a path-derived
 *   ID ("conventions", "guards/review").
 *
 * This module owns naming, merging, selection, and glob expansion only. Entry
 * enumeration is Pi's own, so a new Pi convention (or a fix to one) cannot
 * silently diverge from what the spawned pi actually loads.
 *
 * Discovery stays side-effect free: `resolve()` is called with
 * `onMissing: "skip"`, which never installs and never touches the network,
 * and extension code is never imported.
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { DefaultPackageManager, SettingsManager, type PackageManager } from "@earendil-works/pi-coding-agent";
import { minimatch } from "minimatch";

import { isRecord } from "./json-file.ts";
import type { ResolutionDiagnostic } from "./profile-resolver.ts";
import { getInstancesRootDir } from "./workspace.ts";

export interface DiscoveredPackage {
	/** Selectable package name: package.json "name", or the source minus its
	 *  npm:/git:/github: prefix (and any version spec) when unreadable. */
	name: string;
	/** The source string exactly as configured in the user's settings
	 *  (e.g. "npm:pi-web-access"); accepted as a reference alias. */
	source: string;
	/** Absolute install/local root of the package; undefined when the source is
	 *  configured but not installed on disk (nothing resolved it). */
	root?: string;
	/** Absolute paths of the package's enabled extension entries. */
	entries: string[];
	/** False when the source is configured in settings but no install exists on
	 *  disk. This is the "I could not resolve your entry" fact, and it is not a
	 *  property of the package at all — the package was never found, so it must
	 *  never be reported as empty. */
	installed: boolean;
	/** The raw `package.json#pi.extensions` patterns, whether or not any of them
	 *  matched a file. Present so an empty package can say what it declared
	 *  instead of asserting that it declared nothing. */
	declaredPatterns: string[];
	/** True when the package declares extension entries that exist on disk but
	 *  none of them survived filtering (a settings package entry, or the
	 *  manifest's own patterns). Distinguishes "every entry was filtered out"
	 *  from "declares no extension entries" — the two failures have different
	 *  causes and must not share one message. */
	filteredOut: boolean;
	/** True when the package's own settings entry disables every resource type
	 *  it declares with an explicit empty array (e.g. `"extensions": []`).
	 *
	 *  Pi treats an empty array as "explicitly disable all resources of this
	 *  type" (`applyPackageFilter`, `userPatterns.length === 0`), which is the
	 *  documented way to switch a package off. That is an **intentional**
	 *  disable, not a fault: it must not be reported with the same message as a
	 *  filter that was meant to match something and did not (the
	 *  pi-beads-extension `"./src/index.ts"` incident). Kept separate from
	 *  `filteredOut` so the diagnosis names which of the two happened. */
	deliberatelyDisabled: boolean;
}

export interface DiscoveredLocalExtension {
	/** Selectable ID: the path under the extensions dir, without the file
	 *  extension and with a trailing "/index" collapsed ("conventions",
	 *  "guards/review"). */
	id: string;
	entry: string;
}

export interface ImplicitExtensionDiscovery {
	packages: DiscoveredPackage[];
	/** Loose files, project entries already merged over same-ID global ones. */
	local: DiscoveredLocalExtension[];
	/** Non-fatal notices (skipped packages, shadowed duplicates). */
	warnings: string[];
}

export class ExtensionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ExtensionError";
	}
}

export interface SelectedExtension {
	id: string;
	entry: string;
	origin?: "package" | "local" | "path";
}

export interface SelectExtensionsResult {
	entries: SelectedExtension[];
	unmatched: string[];
	diagnostics?: ResolutionDiagnostic[];
}

function toPosix(filePath: string): string {
	return filePath.split(path.sep).join("/");
}

async function isFile(filePath: string): Promise<boolean> {
	try {
		return (await stat(filePath)).isFile();
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return false;
		throw error;
	}
}

function looksLikePath(reference: string): boolean {
	return (
		reference.startsWith("/") ||
		reference.startsWith("~/") ||
		reference.startsWith("./") ||
		reference.startsWith("../") ||
		/\.(ts|js)$/.test(reference)
	);
}

/** Selectable ID of one entry of a package: the package name when it is the
 *  only entry, otherwise the entry's path relative to the package root. More
 *  than one entry means Pi resolved files on disk, so a root is always present
 *  — an uninstalled package has no entries at all. */
function packageEntryId(pkg: DiscoveredPackage, entryPath: string): string {
	if (pkg.entries.length === 1) return pkg.name;
	const root = pkg.root;
	if (root === undefined) return `${pkg.name}:${toPosix(entryPath)}`;
	return `${pkg.name}:${toPosix(path.relative(root, entryPath))}`;
}

export class DiscoveredExtensions {
	readonly #packages: readonly DiscoveredPackage[];
	readonly #local: readonly DiscoveredLocalExtension[];
	readonly #warnings: string[];
	readonly #entries: ReadonlyMap<string, { id: string; entry: string; packageName?: string; origin: "package" | "local" }>;

	constructor(packages: readonly DiscoveredPackage[], local: readonly DiscoveredLocalExtension[], warnings: string[]) {
		this.#packages = packages;
		this.#local = local;
		this.#warnings = [...warnings];

		const entries = new Map<string, { id: string; entry: string; packageName?: string; origin: "package" | "local" }>();
		for (const loc of local) {
			entries.set(loc.id, { id: loc.id, entry: loc.entry, origin: "local" });
		}
		for (const pkg of packages) {
			for (const entryPath of pkg.entries) {
				const id = packageEntryId(pkg, entryPath);
				if (entries.has(id)) {
					this.#warnings.push(
						`extension id "${id}" is provided by both a local file and package "${pkg.source}"; the local file wins — reference the package as "${pkg.source}"`,
					);
					continue;
				}
				entries.set(id, { id, entry: entryPath, packageName: pkg.name, origin: "package" });
			}
		}
		this.#entries = entries;
	}

	get(id: string): { id: string; entry: string; origin: "package" | "local" } | undefined {
		return this.#entries.get(id);
	}

	list(): SelectedExtension[] {
		return [...this.#entries.values()].map((e) => ({ id: e.id, entry: e.entry, origin: e.origin }));
	}

	warnings(): string[] {
		return [...this.#warnings];
	}

	selectableNames(): string[] {
		const names = new Set(this.#entries.keys());
		for (const pkg of this.#packages) names.add(pkg.name);
		return [...names].sort();
	}

	#packageByNameOrAlias(reference: string): DiscoveredPackage | undefined {
		return this.#packages.find((pkg) => pkg.name === reference || pkg.source === reference);
	}

	#packageEntries(pkg: DiscoveredPackage): SelectedExtension[] {
		return pkg.entries.map((entryPath) => {
			const id = packageEntryId(pkg, entryPath);
			const existing = this.#entries.get(id);
			if (existing !== undefined && existing.entry === entryPath) return existing;
			return { id, entry: entryPath, origin: "package" };
		});
	}

	#unknownMessage(reference: string, names: string[]): string {
		const lines = [
			`unknown extension: "${reference}" — no installed package, extension file, or path matches it.`,
		];
		if (names.length > 0) {
			const shown = names.slice(0, 10);
			lines.push(`discovered: ${shown.join(", ")}${names.length > shown.length ? ` (+${names.length - shown.length} more)` : ""}`);
		}
		const suggestion = names.find(
			(name) =>
				name.toLowerCase().includes(reference.toLowerCase()) || reference.toLowerCase().includes(name.toLowerCase()),
		);
		if (suggestion !== undefined) {
			lines.push(`did you mean "${suggestion}"?`);
		}
		return lines.join("\n");
	}

	async select(
		references: string[],
		options?: {
			/**
			 * Called for every accepted entry with the reference that produced it.
			 * MAY fire more than once for the same entry path when references
			 * overlap; callers MUST union contributors idempotently and MUST NOT
			 * use the callback count as an expansion count. The path is the same
			 * dedupe key the selection uses, so it is collision-safe: two entries
			 * sharing an identifier keep distinct paths.
			 */
			onSelect?: (entryPath: string, id: string, reference: string) => void;
		},
	): Promise<SelectExtensionsResult> {
		const byPath = new Map<string, SelectedExtension>();
		const unmatched: string[] = [];
		const diagnostics: ResolutionDiagnostic[] = [];
		const diagnose = (reference: string, code: string, cause: string, filePath?: string): void => {
			diagnostics.push({ kind: "extension", code, reference, message: `${cause}; not loaded`, ...(filePath !== undefined ? { filePath } : {}) });
		};
		const names = this.selectableNames();

		// Negative globs are exclusions, not minimatch's per-pattern negation
		// syntax: `!pat` in a list means "subtract what `pat` names", and a lone
		// negative declaration means "everything except these matches". Resolve the
		// positive references first and subtract as entries are accepted, so the
		// provenance callback never reports an entry the selection dropped.
		const positiveReferences: string[] = [];
		const negativeReferences: string[] = [];
		for (const reference of references) {
			if (reference.startsWith("!")) negativeReferences.push(reference.slice(1));
			else positiveReferences.push(reference);
		}
		const matchesExclusion = (value: string): boolean => negativeReferences.some((pattern) => minimatch(value, pattern));
		const excludedBy = (entry: SelectedExtension): boolean => {
			if (negativeReferences.length === 0) return false;
			if (matchesExclusion(entry.id)) return true;
			const packageName = this.#entries.get(entry.id)?.packageName;
			return packageName !== undefined && matchesExclusion(packageName);
		};

		const add = (entry: SelectedExtension, reference: string): void => {
			if (excludedBy(entry)) return;
			if (!byPath.has(entry.entry)) byPath.set(entry.entry, entry);
			options?.onSelect?.(entry.entry, entry.id, reference);
		};

		if (positiveReferences.length === 0 && negativeReferences.length > 0) {
			for (const entry of this.list()) if (!excludedBy(entry)) byPath.set(entry.entry, entry);
			// An exclusion carries everything else, so a package whose shipped entry a
			// filter removed would lose behaviour silently; report it unless an
			// exclusion names it. A package with nothing to load loses nothing and
			// stays quiet — that entryless noise is what this rule started from.
			for (const name of names) {
				if (matchesExclusion(name)) continue;
				const pkg = this.#packageByNameOrAlias(name);
				if (pkg === undefined || pkg.name !== name || !pkg.filteredOut) continue;
				const diagnostic = emptyPackageDiagnostic(pkg);
				if (diagnostic !== undefined) diagnose(`!${negativeReferences[0]}`, ...diagnostic);
			}
		}

		for (const reference of positiveReferences) {
			if (reference.includes("*") || reference.includes("?")) {
				// A positive glob that matches a package shipping no entry is
				// diagnosed: the profile asked about that name. Exclusions are not
				// matched here at all — a negative reference names no package, so it
				// can neither ask for one nor be unmatched itself; the filtered-out
				// case an exclusion could hide is reported after the loop.
				let matched = 0;
				for (const name of names) {
					if (!minimatch(name, reference)) continue;
					matched += 1;
					const pkg = this.#packageByNameOrAlias(name);
					const entry = this.#entries.get(name);
					if (pkg !== undefined && pkg.name === name) {
						const pkgEntries = this.#packageEntries(pkg);
						// An excluded package is a decision, not a fault: its absence is the
						// declaration, so it is not reported as a filtered-out loss.
						if (pkgEntries.length === 0 && !matchesExclusion(pkg.name)) {
							const diagnostic = emptyPackageDiagnostic(pkg);
							if (diagnostic !== undefined) diagnose(reference, ...diagnostic);
						}
						for (const pkgEntry of pkgEntries) add(pkgEntry, reference);
					}
					if (entry !== undefined) add(entry, reference);
				}
				if (matched === 0) {
					unmatched.push(reference);
					diagnose(reference, "zero-match", `"extension:${reference}" matched nothing this resolution`);
				}
				continue;
			}

			const entry = this.#entries.get(reference);
			if (entry !== undefined) {
				add(entry, reference);
				continue;
			}
			const pkg = this.#packageByNameOrAlias(reference);
			if (pkg !== undefined) {
				const pkgEntries = this.#packageEntries(pkg);
				if (pkgEntries.length === 0) {
					if (!matchesExclusion(pkg.name)) {
						const diagnostic = emptyPackageDiagnostic(pkg);
						if (diagnostic !== undefined) diagnose(reference, ...diagnostic);
					}
					continue;
				}
				for (const pkgEntry of pkgEntries) add(pkgEntry, reference);
				continue;
			}
			if (looksLikePath(reference)) {
				if (!path.isAbsolute(reference) && !reference.startsWith("~/")) {
					diagnose(reference, "relative-path", `extension reference "${reference}" is a relative path; profiles take absolute paths (or ~/...) — catalogs live in both global and project scope, so a relative base would be ambiguous`);
					continue;
				}
				const resolved = reference.startsWith("~/")
					? path.join(process.env.HOME ?? "", reference.slice(1))
					: path.resolve(reference);
				if (!(await isFile(resolved))) {
					diagnose(reference, "missing-path", `extension path not found: ${resolved}; restore the file or remove the reference`, resolved);
					continue;
				}
				add({ id: resolved, entry: resolved, origin: "path" }, reference);
				continue;
			}
			diagnose(reference, "unknown-reference", `${this.#unknownMessage(reference, names)} Install the extension or correct the reference`);
		}

		// The exclusion-only base is the only place an exclusion can silently drop
		// behaviour, and that report is emitted where the base is built above.

		return { entries: [...byPath.values()], unmatched, ...(diagnostics.length > 0 ? { diagnostics } : {}) };
	}
}

/** Derives a package name from its source string when package.json is
 *  unreadable: strips the npm:/git:/github: prefix and any version spec
 *  (scoped names keep their "@scope/" prefix). */
export function packageNameFromSource(source: string): string {
	let name = source.replace(/^(npm|git|github):/, "");
	if (name.startsWith("@")) {
		// @scope/pkg[@version] — cut a version spec only after the scope path.
		const slash = name.indexOf("/");
		const versionAt = slash === -1 ? -1 : name.indexOf("@", slash);
		if (versionAt !== -1) name = name.slice(0, versionAt);
	} else {
		const versionAt = name.indexOf("@");
		if (versionAt !== -1) name = name.slice(0, versionAt);
	}
	return name;
}

/** Diagnostic code + cause for a package that resolved no entries.
 *
 *  Two causes were previously reported with one message, which read as a package-author
 *  fault ("declares no extension entries") even when the package declared
 *  `./src/index.ts` and a settings filter discarded it — the real fault in the
 *  pi-beads-extension incident, where a `./`-prefixed filter never matched Pi's
 *  package-root-relative paths and disabled the package's extension plus all 14
 *  prompt templates for ~3 weeks behind a message that blamed the package.
 *
 *  A package only reaches `#packages` when some declared entry exists on disk, so
 *  `filteredOut` means entries were found and then filtered. The remaining case is a
 *  manifest whose globs match nothing — still author-fixable, but named accurately.
 *
 *  A deliberate switch-off returns no diagnostic at all. An empty list is a chosen
 *  state (`applyPackageFilter` reads `userPatterns.length === 0` as "disable every
 *  resource of this type"), and warning on a chosen state teaches lanes to ignore
 *  the warnings that do name real faults. Silence is the accurate report. */
function emptyPackageDiagnostic(pkg: DiscoveredPackage): [code: string, cause: string] | undefined {
	if (pkg.deliberatelyDisabled) return undefined;
	if (pkg.filteredOut) {
		return [
			"filtered-by-settings",
			`package "${pkg.name}" declares extension entries, but every one is filtered out by this package's settings entry (or by its own manifest patterns); check that entry's filters — a "./"-prefixed path never matches Pi's package-root-relative paths`,
		];
	}
	// Configured but never installed: the resolver found no package content at
	// all. Reporting this as an empty package would assert a fact about a
	// package nobody located, and its remedy (install it) is not the remedy for
	// a package that really ships nothing.
	if (!pkg.installed) {
		return [
			"not-installed",
			`package "${pkg.name}" is configured as "${pkg.source}" but is not installed on disk; the resolver never found it — install it or remove the reference`,
		];
	}
	const root = pkg.root ?? "its install root";
	if (pkg.declaredPatterns.length === 0) {
		return [
			"empty-package",
			`package "${pkg.name}" is installed at ${root} and declares no "pi.extensions" entries; there is nothing to load — install a package that ships an extension or remove the reference`,
		];
	}
	return [
		"empty-package",
		`package "${pkg.name}" is installed at ${root} but none of its declared extension entries exist (${pkg.declaredPatterns.join(", ")}); fix the manifest patterns or remove the reference`,
	];
}

/** Selectable ID for a loose extension file: its path under the extensions
 *  dir without the file extension, with a trailing "/index" collapsed so a
 *  directory-style extension is referenced by its directory name. */
function looseId(filePath: string, extensionsDir: string): string {
	const rel = toPosix(path.relative(extensionsDir, filePath));
	const collapsed = rel.replace(/(?:^|\/)index\.(ts|js)$/, "");
	const base = collapsed === "" ? rel : collapsed;
	return base.replace(/\.(ts|js)$/, "");
}

/** Reads a package's manifest for the two facts discovery needs from it: its
 *  display name (falling back to the source string when unreadable) and the
 *  extension patterns it declares, so "declares nothing" and "declared
 *  nothing that exists" can be reported as the different things they are. */
async function readManifest(root: string | undefined, source: string): Promise<{ name: string; declaredPatterns: string[] }> {
	if (root === undefined) return { name: packageNameFromSource(source), declaredPatterns: [] };
	try {
		const manifest: unknown = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
		if (isRecord(manifest)) {
			const name = typeof manifest.name === "string" && manifest.name.length > 0 ? manifest.name : packageNameFromSource(source);
			const pi = isRecord(manifest.pi) ? manifest.pi : undefined;
			const declared = pi?.extensions;
			return {
				name,
				declaredPatterns: Array.isArray(declared) ? declared.filter((item): item is string => typeof item === "string") : [],
			};
		}
	} catch {
		// Not installed (a skipped source) or unreadable — derive from source.
	}
	return { name: packageNameFromSource(source), declaredPatterns: [] };
}

export interface DiscoverExtensionsOptions {
	/** Project working directory (Pi's cwd). */
	cwd: string;
	/** The user's real agent dir (e.g. ~/.pi/agent). */
	agentDir: string;
	/**
	 * Whether the project at `cwd` is trusted (the launcher's trust check).
	 * Untrusted projects contribute nothing: no project settings packages, no
	 * `.pi/extensions` files. Defaults to false.
	 */
	projectTrusted?: boolean;
}

/** Builds the Pi package manager that owns discovery for one cwd/agentDir.
 *  Returns the settings manager too: the deliberate-disable diagnosis needs the
 *  raw package entries, which the resolver does not surface. */
function createPackageManager(options: DiscoverExtensionsOptions): { packageManager: PackageManager; settingsManager: SettingsManager } {
	const settingsManager = SettingsManager.create(options.cwd, options.agentDir, {
		projectTrusted: options.projectTrusted ?? false,
	});
	return {
		packageManager: new DefaultPackageManager({
			cwd: options.cwd,
			agentDir: options.agentDir,
			settingsManager,
		}),
		settingsManager,
	};
}

/** Sources whose settings entry explicitly disables a resource type with an
 *  empty array. Pi reads `userPatterns.length === 0` as "disable every resource
 *  of this type", so an explicit `"extensions": []` is a deliberate switch-off;
 *  a non-empty list that matches nothing is a different, usually accidental,
 *  failure. Both arrive here with zero resolved entries, so the raw entry is the
 *  only thing that tells them apart.
 *
 *  **Only a hand-authored settings file can express intent.** A generated instance
 *  writes `rewritten.extensions = packageExtensions.get(source) ?? []`, so an
 *  empty list there is *derived* — it records that discovery enabled nothing,
 *  not that anyone chose to disable it. Reading it as deliberate would relabel
 *  exactly the pi-beads-extension fault as "not a fault", which is the failure
 *  this diagnostic exists to prevent. So when the surveyed agent dir is one of
 *  pi-profile's own per-launch instances, report `deliberatelyDisabled: false`
 *  and let `filteredOut` carry the truth. */
function isGeneratedInstanceDir(agentDir: string): boolean {
	const root = getInstancesRootDir();
	return agentDir === root || agentDir.startsWith(root + path.sep);
}

function deliberatelyDisabledSources(settingsManager: SettingsManager, agentDir: string): Set<string> {
	const disabled = new Set<string>();
	// A derived empty list is not an authored one; see the note above.
	if (isGeneratedInstanceDir(agentDir)) return disabled;
	const global = settingsManager.getGlobalSettings();
	const project = settingsManager.getProjectSettings();
	for (const list of [global.packages, project.packages]) {
		for (const entry of list ?? []) {
			if (!isRecord(entry)) continue;
			const source = entry.source;
			if (typeof source !== "string" || source.length === 0) continue;
			// `extensions` is the resource type this diagnosis is about; an explicit
			// empty array is the documented "disable all" spelling.
			const extensions = entry.extensions;
			if (Array.isArray(extensions) && extensions.length === 0) disabled.add(source);
		}
	}
	return disabled;
}

interface PackageGroup {
	source: string;
	root: string;
	entries: string[];
	/** Some declared entry exists on disk, even if all are disabled — keeps
	 *  "package is filtered out" distinguishable from "package has no
	 *  extensions". */
	known: boolean;
}

/** Runs Pi's own resolution once and classifies the result into pi-profile's
 *  selectable model. */
async function resolveImplicit(packageManager: PackageManager, agentDir: string, deliberatelyDisabled: Set<string>): Promise<ImplicitExtensionDiscovery> {
	const warnings: string[] = [];
	// `skip` is the API's read-only mode: missing sources are reported as
	// absent instead of triggering an install (no network, no mutation).
	const resolved = await packageManager.resolve(async () => "skip");
	// Sort for deterministic IDs and ordering: Pi preserves directory read
	// order, which varies by filesystem.
	const resources = [...resolved.extensions].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

	const groups = new Map<string, PackageGroup>();
	const userLoose = new Map<string, DiscoveredLocalExtension>();
	const projectLoose = new Map<string, DiscoveredLocalExtension>();

	for (const resource of resources) {
		const { source, scope, origin, baseDir } = resource.metadata;
		if (origin === "package") {
			// Project-scope packages install under the project's .pi/npm, which
			// generated global-scope settings cannot reference.
			if (scope === "project") continue;
			if (baseDir === undefined) continue;
			const group = groups.get(source) ?? { source, root: baseDir, entries: [], known: false };
			// A local source with no manifest and no convention dir resolves to
			// the directory itself; the loader imports paths verbatim, so it is
			// not selectable and must not be advertised.
			if (await isFile(resource.path)) {
				group.known = true;
				if (resource.enabled && !group.entries.includes(resource.path)) group.entries.push(resource.path);
			}
			groups.set(source, group);
			continue;
		}
		// Settings-declared paths (`extensions: [...]`) are already concrete
		// files, so profiles reference them directly instead of through a
		// derived ID; only auto-discovered directory contents become IDs.
		if (!resource.enabled || source !== "auto") continue;
		const extensionsDir = path.join(baseDir ?? agentDir, "extensions");
		const id = looseId(resource.path, extensionsDir);
		const target = scope === "project" ? projectLoose : userLoose;
		const existing = target.get(id);
		if (existing === undefined) {
			target.set(id, { id, entry: resource.path });
			continue;
		}
		// Pi reports a `.ts`/`.js` stem pair as two entries; keep its
		// TypeScript-first convention, but say so instead of silently
		// shadowing the file the loader would pick.
		if (!existing.entry.endsWith(".ts") && resource.path.endsWith(".ts")) {
			warnings.push(`extension "${id}" exists as both .ts and .js in ${extensionsDir}; the .ts file is used`);
			target.set(id, { id, entry: resource.path });
		}
	}

	const packages: DiscoveredPackage[] = [];
	for (const group of groups.values()) {
		const { name, declaredPatterns } = await readManifest(group.root, group.source);
		packages.push({
			name,
			source: group.source,
			root: group.root,
			entries: group.entries,
			installed: true,
			declaredPatterns,
			// `group.known` means some declared entry exists on disk, so an empty
			// resolved list can only mean filtering removed every entry. A package
			// with no resolved resource at all is empty instead, and says so.
			filteredOut: group.known && group.entries.length === 0,
			// A deliberate switch-off is a property of the settings entry, not of
			// whether Pi produced a resource for it: a package with no extension at
			// all is still deliberately switched off by an explicit `[]`.
			deliberatelyDisabled: group.entries.length === 0 && deliberatelyDisabled.has(group.source),
		});
	}
	// Pi's resolver only reports a package through a resource it produced, so a
	// source that is installed but ships no extension — or is configured and not
	// installed at all — disappears from discovery entirely. A profile that then
	// names it is told "unknown extension: no installed package matches it",
	// which asserts the reference is wrong when the truth is a fact about the
	// package. Carry both onto the model, each with its own state, so the
	// diagnosis can name the actual cause.
	for (const configured of packageManager.listConfiguredPackages()) {
		if (configured.scope !== "user") continue; // project scope is outside profile selection
		if (groups.has(configured.source)) continue;
		const installed = configured.installedPath !== undefined;
		const { name, declaredPatterns } = await readManifest(configured.installedPath, configured.source);
		packages.push({
			name,
			source: configured.source,
			...(installed ? { root: configured.installedPath } : {}),
			entries: [],
			installed,
			declaredPatterns,
			filteredOut: false,
			deliberatelyDisabled: deliberatelyDisabled.has(configured.source),
		});
	}

	// Project loose files override same-ID global ones, mirroring the
	// project-over-global catalog override convention.
	const merged = new Map(userLoose);
	for (const [id, entry] of projectLoose) merged.set(id, entry);

	return { packages, local: [...merged.values()], warnings };
}

export async function discoverImplicitExtensions(options: DiscoverExtensionsOptions): Promise<ImplicitExtensionDiscovery> {
	const { packageManager, settingsManager } = createPackageManager(options);
	return await resolveImplicit(packageManager, options.agentDir, deliberatelyDisabledSources(settingsManager, options.agentDir));
}

export async function discoverExtensions(options: DiscoverExtensionsOptions): Promise<DiscoveredExtensions> {
	const raw = await discoverImplicitExtensions(options);
	return new DiscoveredExtensions(raw.packages, raw.local, raw.warnings);
}
