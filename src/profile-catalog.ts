/**
 * ProfileCatalog: reads profile definitions from the global catalog
 * (`~/.pi-profile-switch/profiles/`, or `PI_PROFILE_SWITCH_DIR/profiles/`)
 * and, for trusted projects, the project catalog (`<projectDir>/.pi/profiles/`).
 *
 * Invariants:
 * - Each profile is stored in a separate `<name>.json` file.
 * - Filename indexing decides project precedence before definition reads, and
 *   the index keeps both halves per name so a composing winner can name its
 *   base without a directory scan.
 * - Only selected winners are parsed; listing isolates definition errors.
 * - A shadowed global definition is read only as the composition base of a
 *   winning project definition that declares `"promptStrategy": "append"`.
 * - The caller supplies projectDir only after its trust check passes.
 */

import { readFileSync, type Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";

import { CatalogError } from "./catalog-error.ts";
import { getGlobalProfilesDir } from "./workspace.ts";
import { isRecord, readJsonFile } from "./json-file.ts";
import {
	composeProfileDefinitions,
	compositionMetadata,
	resolvePromptStrategy,
	type ProfileComposition,
	type ProfileScope,
	type PromptStrategy,
} from "./profile-composition.ts";
import { parseSubagentSettings, SubagentSettingsError, type ProfileSubagentSettings } from "./subagent-settings.ts";

export { CatalogError } from "./catalog-error.ts";

/* The supported-field inventory is derived from the shipped schema so the
 * unknown-key warning and the schema cannot drift. It drives that warning
 * only: assigning a field's value is the parser's job. */
const supportedFields = Object.keys(
	(JSON.parse(readFileSync(new URL("../schemas/profiles.schema.json", import.meta.url), "utf8")) as {
		properties: Record<string, unknown>;
	}).properties,
);

export const DEFAULT_PROFILE_NAME = "default";
export const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface ProfileModel {
	provider: string;
	id: string;
	thinkingLevel?: string;
}

/** The harness key that owns `defaultProvider`/`defaultThinkingLevel` and is the
 *  default entry of a model map. A harness with no entry of its own resolves to it. */
export const PI_HARNESS = "pi";

/** A model id, or a per-harness map of model ids.
 *
 * A plain string is the legacy form: it names the Pi model, and it is the value
 * every harness without an entry in a map falls back to. The map lives on
 * `defaultModel` itself — there is deliberately no `harnesses` wrapper — so a
 * future harness adds a key (`"droid"`, `"agy"`), not a new mechanism.
 *
 * The ids are per-harness because they genuinely differ: Pi knows
 * `claude-haiku-5.5` (dots); Droid 1.23.0 rejects that and accepts
 * `claude-haiku-5-5` (hyphens). Neither is normalised to the other: a map is a
 * declaration of what each harness should be told, and rewriting an id would
 * hide a wrong one until launch. */
export type ProfileModelDeclaration = string | Record<string, string>;

/** `resolveModel(profile, harness)` — the one rule both readers implement.
 *
 *   1. a string `defaultModel` applies to every harness (legacy);
 *   2. otherwise the map's `harness` entry, when it is a string;
 *   3. otherwise the map's `pi` entry, because `pi` is the default entry;
 *   4. otherwise undefined — the profile declared no model this harness can use.
 *
 * Own properties only: a map key such as `toString` must never resolve through
 * the prototype chain to a function and be carried as a model id. */
export function resolveModel(
	definition: Pick<ProfileDefinition, "defaultModel">,
	harness: string,
): string | undefined {
	const declared = definition.defaultModel;
	if (typeof declared === "string") return declared;
	if (declared === undefined || declared === null || typeof declared !== "object") return undefined;
	if (Object.hasOwn(declared, harness)) {
		const own = declared[harness];
		if (typeof own === "string") return own;
	}
	if (Object.hasOwn(declared, PI_HARNESS)) {
		const fallback = declared[PI_HARNESS];
		if (typeof fallback === "string") return fallback;
	}
	return undefined;
}

/** A profile definition as stored in a catalog file. All fields optional:
 *  undeclared fields leave Pi's behavior untouched (PRD default-first rule).
 *  Model fields mirror Pi's settings.json keys (defaultProvider/defaultModel/
 *  defaultThinkingLevel) for direct compatibility. */
export interface ProfileDefinition {
	label?: string;
	description?: string;
	/** A pi-modes key this profile launches as. Exported as PI_MODE into the
	 *  Pi the launcher spawns; absent means the profile names no role, and none
	 *  is ever defaulted for it. */
	mode?: string;
	/** Composition strategy. Retained as a parsed field, not merely tolerated:
	 *  the catalog assigns it and `resolvePromptStrategy` validates it. */
	promptStrategy?: PromptStrategy;
	skills?: string[];
	extensions?: string[];
	mcps?: string[];
	tools?: string[];
	/** Literal MCP tool names per server; globs are rejected. */
	mcp_tools?: Record<string, string[]>;
	defaultProvider?: string;
	/** A model id, or a per-harness map of model ids (see
	 *  {@link ProfileModelDeclaration}). Pi always reads the resolved string. */
	defaultModel?: ProfileModelDeclaration;
	defaultThinkingLevel?: string;
	/** Opt-in only (swarm-prmho): true keeps a resumed/continued session's
	 *  recorded model and thinking level; omitted/false re-asserts the
	 *  declared model ahead of resume flags at launch. */
	preserveRecordedModel?: boolean;
	instructions?: string;
	subagents?: ProfileSubagentSettings;
}

/** Where a profile's definition came from. */
export type ProfileSource = "builtin" | "global" | "project";

interface CatalogEntry {
	source: "global" | "project";
	filePath: string;
}

export interface ResolvedProfile {
	name: string;
	source: ProfileSource;
	definition: ProfileDefinition;
	warnings?: string[];
	/** Present only when the winner declares `"promptStrategy": "append"`: the
	 *  branch, both paths, and both contributor sets, retained for the surfaces
	 *  that report a composition. `source` stays the winner's scope. */
	composition?: ProfileComposition;
}

export interface CatalogListItem {
	name: string;
	source: ProfileSource;
	/** True when a project winner *replaces* a same-named global definition. A
	 *  winner that composes with that global base (a trusted `append`) does not
	 *  shadow or replace it, so that entry keeps this false. */
	shadowsGlobal: boolean;
	/** True only for a project winner that composes with a global namesake, i.e.
	 *  a trusted `append` winner whose base exists. Derivable per entry without
	 *  reading any other name's definition. */
	composesGlobal: boolean;
	available: boolean;
	definition?: ProfileDefinition;
	composition?: ProfileComposition;
	error?: string;
	warnings?: string[];
}

/** Reads the optional `promptStrategy` field. The accepted set and the
 *  per-scope validity are owned by the contract, not by the schema: an
 *  unsupported value and `"append"` in a global definition are field errors
 *  naming the file, the profile, and the accepted values. */
function readPromptStrategy(
	value: unknown,
	profileName: string,
	scope: ProfileScope,
	filePath?: string,
): PromptStrategy | undefined {
	if (value === undefined) return undefined;
	return resolvePromptStrategy(value, scope, { profile: profileName, ...(filePath !== undefined ? { filePath } : {}) });
}

function readStringArray(value: unknown, field: string, profileName: string, filePath?: string): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
		const prefix = filePath ? `${filePath}: ` : "";
		throw new CatalogError(`${prefix}profile "${profileName}": "${field}" must be an array of strings`);
	}
	return value as string[];
}

function readOptionalString(value: unknown, field: string, profileName: string, filePath?: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") {
		const prefix = filePath ? `${filePath}: ` : "";
		throw new CatalogError(`${prefix}profile "${profileName}": "${field}" must be a string`);
	}
	return value;
}

function readOptionalBoolean(value: unknown, field: string, profileName: string, filePath?: string): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") {
		const prefix = filePath ? `${filePath}: ` : "";
		throw new CatalogError(`${prefix}profile "${profileName}": "${field}" must be a boolean`);
	}
	return value;
}

/** Reads `defaultModel`: a string (legacy, unchanged) or a per-harness map of
 *  strings. Anything else is a field error naming the file, the profile and the
 *  accepted shapes — a silently ignored declaration is a lane launched on a
 *  model it never asked for. An empty key is rejected because it can never be a
 *  harness name, and a non-string value because the resolved value is handed to
 *  Pi (and to Droid) as a model id. */
function readOptionalModel(
	value: unknown,
	profileName: string,
	filePath?: string,
): ProfileModelDeclaration | undefined {
	if (value === undefined) return undefined;
	const prefix = filePath ? `${filePath}: ` : "";
	if (typeof value === "string") return value;
	if (!isRecord(value) || Array.isArray(value)) {
		throw new CatalogError(
			`${prefix}profile "${profileName}": "defaultModel" must be a model id string or an object mapping harness names to model ids (e.g. {"pi": "…", "droid": "…"})`,
		);
	}
	const entries: Array<[string, string]> = [];
	for (const [harness, id] of Object.entries(value)) {
		if (harness.trim() === "") {
			throw new CatalogError(`${prefix}profile "${profileName}": "defaultModel" has an empty harness key`);
		}
		if (typeof id !== "string") {
			throw new CatalogError(
				`${prefix}profile "${profileName}": "defaultModel.${harness}" must be a model id string`,
			);
		}
		entries.push([harness, id]);
	}
	return Object.fromEntries(entries);
}

function isGlobPattern(value: string): boolean {
	return (
		value.includes("*") ||
		value.includes("?") ||
		value.includes("[") ||
		value.includes("]") ||
		value.includes("{") ||
		value.includes("}")
	);
}

function readMcpTools(
	value: unknown,
	profileName: string,
	filePath?: string,
): Record<string, string[]> | undefined {
	if (value === undefined) return undefined;
	const prefix = filePath ? `${filePath}: ` : "";
	if (!isRecord(value)) {
		throw new CatalogError(`${prefix}profile "${profileName}": "mcp_tools" must be an object of string arrays`);
	}
	const entries: Array<[string, string[]]> = [];
	for (const [server, tools] of Object.entries(value)) {
		if (isGlobPattern(server)) {
			throw new CatalogError(
				`${prefix}profile "${profileName}": "mcp_tools" server "${server}" is a glob pattern; literal MCP server names are required`,
			);
		}
		if (!Array.isArray(tools) || tools.some((entry) => typeof entry !== "string")) {
			throw new CatalogError(`${prefix}profile "${profileName}": "mcp_tools" must be an object of string arrays`);
		}
		for (const tool of tools) {
			if (isGlobPattern(tool)) {
				throw new CatalogError(
					`${prefix}profile "${profileName}": "mcp_tools" entry "${tool}" in server "${server}" is a glob pattern; literal MCP tool names are required`,
				);
			}
		}
		entries.push([server, [...tools]]);
	}
	return Object.fromEntries(entries);
}

/** Parses one raw profile definition; the single read-time validator so
 *  catalog files and any external writer stay loadable. `scope` decides which
 *  strategy values are valid: `append` composes a project definition, and a
 *  global definition has no base to compose with. The default is the
 *  permissive project scope, which is what an external writer's definition is. */
export function parseProfileDefinition(
	name: string,
	raw: unknown,
	filePath?: string,
	onWarning?: (message: string) => void,
	scope: ProfileScope = "project",
): ProfileDefinition {
	if (!isRecord(raw)) {
		const prefix = filePath ? `${filePath}: ` : "";
		throw new CatalogError(`${prefix}profile "${name}" must be an object`);
	}
	for (const key of Object.keys(raw)) {
		if (!supportedFields.includes(key)) {
			onWarning?.(`${filePath ? `${filePath}: ` : ""}profile "${name}": unknown field "${key}" ignored; supported fields: ${supportedFields.join(", ")}`);
		}
	}
	const definition: ProfileDefinition = {};
	const label = readOptionalString(raw.label, "label", name, filePath);
	if (label !== undefined) definition.label = label;
	const description = readOptionalString(raw.description, "description", name, filePath);
	if (description !== undefined) definition.description = description;
	// Trimmed at the boundary: a value of spaces names no key, and exporting it
	// would turn "no role" into an unavailable-mode error at Pi startup.
	const mode = readOptionalString(raw.mode, "mode", name, filePath)?.trim();
	if (mode !== undefined && mode !== "") definition.mode = mode;
	const promptStrategy = readPromptStrategy(raw.promptStrategy, name, scope, filePath);
	if (promptStrategy !== undefined) definition.promptStrategy = promptStrategy;
	for (const field of ["skills", "extensions", "mcps", "tools"] as const) {
		const entries = readStringArray(raw[field], field, name, filePath);
		if (entries !== undefined) definition[field] = entries;
	}
	const mcpTools = readMcpTools(raw.mcp_tools, name, filePath);
	if (mcpTools !== undefined) definition.mcp_tools = mcpTools;
	const defaultProvider = readOptionalString(raw.defaultProvider, "defaultProvider", name, filePath);
	if (defaultProvider !== undefined) definition.defaultProvider = defaultProvider;
	const defaultModel = readOptionalModel(raw.defaultModel, name, filePath);
	if (defaultModel !== undefined) definition.defaultModel = defaultModel;
	const defaultThinkingLevel = readOptionalString(raw.defaultThinkingLevel, "defaultThinkingLevel", name, filePath);
	if (defaultThinkingLevel !== undefined) definition.defaultThinkingLevel = defaultThinkingLevel;
	const preserveRecordedModel = readOptionalBoolean(raw.preserveRecordedModel, "preserveRecordedModel", name, filePath);
	if (preserveRecordedModel !== undefined) definition.preserveRecordedModel = preserveRecordedModel;
	const instructions = readOptionalString(raw.instructions, "instructions", name, filePath);
	if (instructions !== undefined) definition.instructions = instructions;
	try {
		const subagents = parseSubagentSettings(raw.subagents, { profile: name, ...(filePath !== undefined ? { filePath } : {}) });
		if (subagents !== undefined) definition.subagents = subagents;
	} catch (error) {
		if (error instanceof SubagentSettingsError) throw new CatalogError(error.message);
		throw error;
	}
	return definition;
}

/** Indexes regular JSON files without reading their definitions. */
async function indexCatalogDirectory(dirPath: string, diagnostics: string[]): Promise<Map<string, string>> {
	let entries: Dirent[];
	try {
		entries = await readdir(dirPath, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return new Map();
		}
		throw error;
	}

	// Filter to .json files and sort alphabetically by file name
	const jsonEntries = entries.filter((entry) => entry.name.endsWith(".json"));
	jsonEntries.sort((a, b) => a.name.localeCompare(b.name));

	const profiles = new Map<string, string>();
	for (const entry of jsonEntries) {
		const fullPath = path.join(dirPath, entry.name);
		let isFile = entry.isFile();
		if (!isFile && entry.isSymbolicLink()) {
			try {
				const st = await stat(fullPath);
				isFile = st.isFile();
			} catch {
				continue;
			}
		}
		if (!isFile) continue;

		const profileName = entry.name.slice(0, -".json".length);
		if (profileName === DEFAULT_PROFILE_NAME) {
			diagnostics.push(`${fullPath}: "${DEFAULT_PROFILE_NAME}" is built in and must not be defined in the catalog`);
			continue;
		}
		if (!PROFILE_NAME_PATTERN.test(profileName)) {
			diagnostics.push(`${fullPath}: invalid profile name "${profileName}" (must match ${PROFILE_NAME_PATTERN})`);
			continue;
		}

		profiles.set(profileName, fullPath);
	}
	return profiles;
}

export class ProfileCatalog {
	readonly #profiles: ReadonlyMap<string, CatalogEntry>;
	readonly #globalFiles: ReadonlyMap<string, string>;
	readonly #globalNames: ReadonlySet<string>;
	readonly #diagnostics: readonly string[];

	private constructor(
		profiles: ReadonlyMap<string, CatalogEntry>,
		globalFiles: ReadonlyMap<string, string>,
		globalNames: ReadonlySet<string>,
		diagnostics: string[],
	) {
		this.#profiles = profiles;
		this.#globalFiles = globalFiles;
		this.#globalNames = globalNames;
		this.#diagnostics = diagnostics;
	}

	/** Indexes global and trusted-project filenames. Project winners keep the
	 *  global position; project-only names follow in alphabetical order. Both
	 *  halves stay indexed per name, so an `append` winner can name its base
	 *  without a directory scan and a replacement winner never touches it. */
	static async load(_agentDir: string, options?: { projectDir?: string }): Promise<ProfileCatalog> {
		const diagnostics: string[] = [];
		const globalProfiles = await indexCatalogDirectory(getGlobalProfilesDir(), diagnostics);
		const profiles = new Map<string, CatalogEntry>();
		for (const [name, filePath] of globalProfiles) {
			profiles.set(name, { source: "global", filePath });
		}
		if (options?.projectDir !== undefined) {
			const projectProfiles = await indexCatalogDirectory(path.join(options.projectDir, ".pi", "profiles"), diagnostics);
			for (const [name, filePath] of projectProfiles) {
				profiles.set(name, { source: "project", filePath });
			}
		}
		return new ProfileCatalog(profiles, globalProfiles, new Set(globalProfiles.keys()), diagnostics);
	}

	hasGlobal(name: string): boolean {
		return this.#globalNames.has(name);
	}

	diagnostics(): string[] {
		return [...this.#diagnostics];
	}

	/** Parses one definition and collects its unknown-field warnings. */
	#parseDefinition(name: string, raw: unknown, filePath: string, scope: ProfileScope): { definition: ProfileDefinition; warnings: string[] } {
		const warnings: string[] = [];
		const definition = parseProfileDefinition(name, raw, filePath, (warning) => warnings.push(warning), scope);
		return { definition, warnings };
	}

	/** Reads one definition freshly, classifying read failures by the same rules
	 *  the catalog has always used. */
	async #readDefinition(name: string, filePath: string, scope: ProfileScope): Promise<{ definition: ProfileDefinition; warnings: string[] }> {
		const result = await readJsonFile(filePath);
		if (!result.ok) {
			throw new CatalogError(result.reason === "missing"
				? `${filePath}: profile "${name}" disappeared; retry resolution`
				: `invalid JSON in ${filePath}`);
		}
		return this.#parseDefinition(name, result.value, filePath, scope);
	}

	/** Reads the winning definition, freshly on every resolution. The shadowed
	 *  global file is read only as the composition base of a trusted project
	 *  winner that declares `"promptStrategy": "append"`; a replacement winner
	 *  (absent strategy or `replace`) never opens it. Composition is never
	 *  cached: the merged definition exists only in this result. */
	async resolve(name: string): Promise<ResolvedProfile | undefined> {
		if (!PROFILE_NAME_PATTERN.test(name)) {
			throw new CatalogError(`invalid profile name "${name}" (must match ${PROFILE_NAME_PATTERN})`);
		}
		if (name === DEFAULT_PROFILE_NAME) {
			return { name: DEFAULT_PROFILE_NAME, source: "builtin", definition: {} };
		}
		const entry = this.#profiles.get(name);
		if (entry === undefined) return undefined;
		const winner = await this.#readDefinition(name, entry.filePath, entry.source);
		if (winner.definition.promptStrategy !== "append") {
			return {
				name,
				source: entry.source,
				definition: winner.definition,
				...(winner.warnings.length > 0 ? { warnings: winner.warnings } : {}),
			};
		}
		// Only a project definition can declare `append`; the parser rejects it in a
		// global catalog, so this winner is a project entry. An absent namesake is
		// the standalone branch, not an error and not a fallback to another name.
		const globalPath = this.#globalFiles.get(name);
		let base: { definition: ProfileDefinition; warnings: string[] } | undefined;
		if (globalPath !== undefined) {
			const baseFile = await readJsonFile(globalPath);
			if (baseFile.ok) {
				base = this.#parseDefinition(name, baseFile.value, globalPath, "global");
			} else if (baseFile.reason === "invalid") {
				// An existing but malformed base fails closed, naming that file; neither
				// half is applied.
				throw new CatalogError(`invalid JSON in ${globalPath}`);
			}
			// A base that vanished between indexing and this read is absent, not
			// malformed: absence is not an error, so the standalone branch applies.
		}
		const composed = composeProfileDefinitions(base?.definition, winner.definition, {
			globalPath,
			projectPath: entry.filePath,
		});
		const warnings = [...winner.warnings, ...(base?.warnings ?? [])];
		return {
			name,
			source: entry.source,
			definition: composed.definition,
			composition: compositionMetadata(composed, { globalPath, projectPath: entry.filePath }),
			...(warnings.length > 0 ? { warnings } : {}),
		};
	}

	/** Lists only winners, retaining expected definition errors per entry. */
	async list(): Promise<CatalogListItem[]> {
		const items: CatalogListItem[] = [{ name: DEFAULT_PROFILE_NAME, source: "builtin", definition: {}, available: true, shadowsGlobal: false, composesGlobal: false }];
		for (const [name, entry] of this.#profiles) {
			const metadata = { name, source: entry.source, shadowsGlobal: entry.source === "project" && this.hasGlobal(name) };
			try {
				const profile = (await this.resolve(name))!;
				// `composesGlobal` is true only when the winner actually composed with a
				// global namesake, which the resolved metadata records; no other name's
				// definition is read to decide it. A composing append consumes the
				// global definition as its base, so it must not also claim to shadow or
				// replace it. A replacement winner keeps the shadowing claim, and an
				// unavailable entry (nothing resolved) keeps its prior metadata because
				// nothing proves the winner composes.
				const composesGlobal = profile.composition?.branch === "composed";
				items.push({
					...profile,
					...metadata,
					shadowsGlobal: metadata.shadowsGlobal && !composesGlobal,
					composesGlobal,
					available: true,
				});
			} catch (error) {
				if (!(error instanceof CatalogError)) throw error;
				items.push({ ...metadata, composesGlobal: false, available: false, error: error.message });
			}
		}
		return items;
	}
}
