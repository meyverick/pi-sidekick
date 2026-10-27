import type { PiScope } from "./settings";

/**
 * Exact argument vectors for the pi CLI. pi's `update` accepts a source but no
 * scope flag; only `remove` and `install` take `-l`.
 */

export function updateArgs(source: string): string[] {
	return ["update", source];
}

export function removeArgs(source: string, scope: PiScope): string[] {
	return scope === "workspace" ? ["remove", source, "-l"] : ["remove", source];
}

export function sessionArgs(sessionFile?: string): string[] {
	return sessionFile ? ["--session", sessionFile] : [];
}
