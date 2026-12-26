import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

/**
 * Reads the two pi settings files the sidebar needs. `packages` holds installed
 * package sources; `extensions` holds extension resources and builtin toggles.
 * Under `pi-bolt`, `piBolt.packages` acts as an overlay on top of `packages`,
 * and global `sidekick.executable` pins the CLI executable strictly.
 * Both are plain JSON owned by pi, so parsing is defensive.
 */

export type PiScope = "workspace" | "global";
export type PiRuntime = "pi-bolt" | "pi";

export interface PiPackageEntry {
	source: string;
	scope: PiScope;
	/** `package` entries can be updated; `resource` entries are informational. */
	kind: "package" | "resource";
	version?: string;
}

export interface PiSettingsFile {
	packages: string[];
	/** Optional `piBolt.packages` overlay entries (present only when configured as an array). */
	piBoltPackages?: string[];
	/** Optional strict executable override from `sidekick.executable`. */
	sidekickExecutable?: string;
	resources: string[];
	sessionDir?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function stringEntries(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

/** Extracts package sources from either plain string entries or `{ source: string }` objects. */
function packageSourceEntries(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const sources: string[] = [];
	for (const entry of value) {
		if (typeof entry === "string") {
			const trimmed = entry.trim();
			if (trimmed.length > 0) sources.push(trimmed);
			continue;
		}
		const record = asRecord(entry);
		if (record && typeof record.source === "string") {
			const trimmed = record.source.trim();
			if (trimmed.length > 0) sources.push(trimmed);
		}
	}
	return sources;
}

/** Returns undefined when the file is missing or cannot be parsed. */
export async function readSettingsFile(filePath: string): Promise<PiSettingsFile | undefined> {
	let parsed: Record<string, unknown> | undefined;
	try {
		parsed = asRecord(JSON.parse(await readFile(filePath, "utf8")));
	} catch {
		return undefined;
	}
	if (!parsed) return undefined;

	const sessionDir = typeof parsed.sessionDir === "string" && parsed.sessionDir.length > 0 ? parsed.sessionDir : undefined;
	const piBolt = asRecord(parsed.piBolt);
	const piBoltPackages = piBolt && Array.isArray(piBolt.packages) ? packageSourceEntries(piBolt.packages) : undefined;
	const sidekick = asRecord(parsed.sidekick);
	const rawExecutable = typeof sidekick?.executable === "string" ? sidekick.executable.trim() : "";
	const sidekickExecutable = rawExecutable.length > 0 ? rawExecutable : undefined;

	return {
		packages: packageSourceEntries(parsed.packages),
		...(piBoltPackages !== undefined ? { piBoltPackages } : {}),
		...(sidekickExecutable !== undefined ? { sidekickExecutable } : {}),
		resources: stringEntries(parsed.extensions),
		sessionDir,
	};
}

/** `npm:name@1.2.3` carries a version; other sources do not. */
export function packageVersion(source: string): string | undefined {
	if (!source.startsWith("npm:")) return undefined;
	const spec = source.slice(4);
	const separator = spec.lastIndexOf("@");
	if (separator <= 0) return undefined;
	const version = spec.slice(separator + 1).trim();
	return version.length > 0 ? version : undefined;
}

/** The package name of an npm source, without its version. */
export function npmPackageName(source: string): string | undefined {
	if (!source.startsWith("npm:")) return undefined;
	const spec = source.slice(4).trim();
	const separator = spec.lastIndexOf("@");
	const name = (separator > 0 ? spec.slice(0, separator) : spec).trim();
	return name.length > 0 ? name : undefined;
}

const PI_TEAM_PACKAGE = "@meyverick/pi-team";
const PI_BOLT_RELAY_PACKAGE = "@meyverick/pi-bolt-relay";
const LOCAL_SOURCE = /^([./~]|[A-Za-z]:[\\/])/;

/** Expands `~` and resolves a relative package source against its settings file's folder. */
function resolveLocalSource(source: string, baseDir: string): string {
	const trimmed = source.trim();
	const expanded =
		trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")
			? join(homedir(), trimmed.slice(1))
			: trimmed;
	return isAbsolute(expanded) ? expanded : resolve(baseDir, expanded);
}

/** Extracts normalized `git:<host>/<path>` identity for git/URL sources, excluding refs and `.git`. */
function gitIdentity(source: string): string | undefined {
	const trimmed = source.trim();
	if (LOCAL_SOURCE.test(trimmed)) return undefined;

	let raw = trimmed;
	if (raw.startsWith("git:")) {
		raw = raw.slice(4);
	} else if (!/^(https?:\/\/|ssh:\/\/|git@)/i.test(raw)) {
		return undefined;
	}

	// Strip optional `@ref` suffix after the repository path.
	const schemeStripped = raw.replace(/^(?:https?:\/\/|ssh:\/\/)/i, "");
	const sshMatch = /^git@([^:/]+):(.+)$/i.exec(schemeStripped);
	let hostAndPath = sshMatch ? `${sshMatch[1]}/${sshMatch[2]}` : schemeStripped;
	const slashIndex = hostAndPath.indexOf("/");
	if (slashIndex <= 0) return undefined;
	const atIndex = hostAndPath.indexOf("@", slashIndex);
	if (atIndex !== -1) hostAndPath = hostAndPath.slice(0, atIndex);
	hostAndPath = hostAndPath.replace(/\.git$/i, "").replace(/\/+$/, "");
	return hostAndPath.includes("/") ? `git:${hostAndPath.toLowerCase()}` : undefined;
}

/**
 * Computes a package's identity matching Pi-Bolt's `getPackageIdentity()`:
 * npm names exclude versions, git URLs exclude refs, and local paths resolve
 * against their settings file's directory.
 */
export function packageIdentity(source: string, baseDir: string): string {
	const trimmed = source.trim();
	const npmName = npmPackageName(trimmed);
	if (npmName) return `npm:${npmName}`;
	const git = gitIdentity(trimmed);
	if (git) return git;
	return `local:${resolveLocalSource(trimmed, baseDir)}`;
}

/**
 * Applies a `piBolt.packages` overlay on top of shared `packages` in order,
 * matching Pi-Bolt's `resolvePackageOverlay()` semantics:
 * - `-<source>` removes any entry matching that identity.
 * - Any other entry replaces a matching identity in place (preserving position)
 *   or appends if not already present.
 */
export function applyPiBoltPackageOverlay(
	shared: readonly string[],
	overrides: readonly string[],
	baseDir: string,
): string[] {
	let packages = [...shared];
	for (const entry of overrides) {
		const excluded = entry.startsWith("-");
		const key = excluded ? packageIdentity(entry.slice(1), baseDir) : packageIdentity(entry, baseDir);
		const index = packages.findIndex((pkg) => packageIdentity(pkg, baseDir) === key);
		packages = packages.filter((pkg) => packageIdentity(pkg, baseDir) !== key);
		if (!excluded) packages.splice(index === -1 ? packages.length : index, 0, entry);
	}
	return packages;
}

export interface PackageSettingsDirs {
	/** Folder containing the global settings file. */
	global: string;
	/** Folder containing the workspace settings file, when the folder has one. */
	workspace?: string;
}

async function isNamedPackageInstalled(
	entries: readonly PiPackageEntry[],
	dirs: PackageSettingsDirs,
	packageName: string,
): Promise<boolean> {
	for (const entry of entries) {
		if (npmPackageName(entry.source) === packageName) return true;
		if (!LOCAL_SOURCE.test(entry.source)) continue;

		const baseDir = entry.scope === "workspace" ? dirs.workspace ?? dirs.global : dirs.global;
		try {
			const parsed = asRecord(
				JSON.parse(await readFile(join(resolveLocalSource(entry.source, baseDir), "package.json"), "utf8")),
			);
			if (parsed?.name === packageName) return true;
		} catch {
			// Missing, unreadable or malformed: this entry is not evidence of the package.
		}
	}
	return false;
}

/**
 * Whether pi-team is installed: an npm source naming the package, or a local
 * path whose package.json names it. Reads are best effort and fail closed.
 */
export function isPiTeamInstalled(
	entries: readonly PiPackageEntry[],
	dirs: PackageSettingsDirs,
): Promise<boolean> {
	return isNamedPackageInstalled(entries, dirs, PI_TEAM_PACKAGE);
}

/**
 * Whether pi-bolt-relay is installed: an npm source naming `@meyverick/pi-bolt-relay`,
 * or a local path whose package.json names it. Reads are best effort and fail closed.
 */
export function isPiBoltRelayInstalled(
	entries: readonly PiPackageEntry[],
	dirs: PackageSettingsDirs,
): Promise<boolean> {
	return isNamedPackageInstalled(entries, dirs, PI_BOLT_RELAY_PACKAGE);
}

function toEntry(source: string, scope: PiScope, kind: PiPackageEntry["kind"]): PiPackageEntry {
	const version = packageVersion(source);
	return version === undefined ? { source, scope, kind } : { source, scope, kind, version };
}

function effectivePackages(
	settings: PiSettingsFile | undefined,
	settingsPath: string | undefined,
	runtime: PiRuntime,
): string[] {
	if (!settings) return [];
	if (runtime === "pi-bolt" && settings.piBoltPackages && settingsPath) {
		return applyPiBoltPackageOverlay(settings.packages, settings.piBoltPackages, dirname(settingsPath));
	}
	return settings.packages;
}

/** Lists installed packages and extension resources for both scopes. */
export async function listPackages(paths: {
	globalSettings: string;
	workspaceSettings?: string;
	runtime?: PiRuntime;
}): Promise<PiPackageEntry[]> {
	const runtime: PiRuntime = paths.runtime ?? "pi";
	const [globalSettings, workspaceSettings] = await Promise.all([
		readSettingsFile(paths.globalSettings),
		paths.workspaceSettings ? readSettingsFile(paths.workspaceSettings) : Promise.resolve(undefined),
	]);

	const entries: PiPackageEntry[] = [];
	for (const source of effectivePackages(workspaceSettings, paths.workspaceSettings, runtime)) {
		entries.push(toEntry(source, "workspace", "package"));
	}
	for (const source of effectivePackages(globalSettings, paths.globalSettings, runtime)) {
		entries.push(toEntry(source, "global", "package"));
	}
	for (const source of workspaceSettings?.resources ?? []) entries.push(toEntry(source, "workspace", "resource"));
	for (const source of globalSettings?.resources ?? []) entries.push(toEntry(source, "global", "resource"));
	return entries;
}
