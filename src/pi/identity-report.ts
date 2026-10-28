import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Reads the session reports written by `bridge/pi-session-bridge.js`. Reads
 * happen on demand: one small file, synchronously, at the moment a guard runs.
 * No watcher and no cache, so a report can never be stale relative to disk.
 */

export interface TerminalReport {
	terminalId: string;
	sessionFile?: string;
	reason: string;
	previousSessionFile?: string;
	updatedAt: string;
}

export function reportFileName(terminalId: string): string {
	return `${terminalId}.json`;
}

/** Returns undefined for a missing, truncated, or foreign report. */
export function parseReport(text: string): TerminalReport | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null) return undefined;

	const record = parsed as Record<string, unknown>;
	if (typeof record.terminalId !== "string" || record.terminalId.length === 0) return undefined;

	const report: TerminalReport = {
		terminalId: record.terminalId,
		reason: typeof record.reason === "string" ? record.reason : "unknown",
		updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
	};
	if (typeof record.sessionFile === "string") report.sessionFile = record.sessionFile;
	if (typeof record.previousSessionFile === "string") report.previousSessionFile = record.previousSessionFile;
	return report;
}

export function readTerminalReport(directory: string, terminalId: string): TerminalReport | undefined {
	try {
		return parseReport(readFileSync(join(directory, reportFileName(terminalId)), "utf8"));
	} catch {
		return undefined;
	}
}

export function forgetTerminalReport(directory: string, terminalId: string): void {
	try {
		rmSync(join(directory, reportFileName(terminalId)), { force: true });
	} catch {
		// A report that cannot be removed is ignored by terminal id.
	}
}
