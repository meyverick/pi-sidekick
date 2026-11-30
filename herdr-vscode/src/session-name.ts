import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

/** Resolves symlinks so spelling variants share one session. Falls back
 * to the input when the path cannot be resolved (e.g. in tests). */
export function canonicalizeFolder(folderPath: string): string {
	try {
		return realpathSync(folderPath);
	} catch {
		return folderPath;
	}
}

/**
 * Derives the isolated herdr session name for a workspace folder (task 2.2,
 * design decision 3). The path is canonicalized first so spelling variants
 * (`/tmp/x` vs `/private/tmp/x` on macOS) share one session.
 */
export function sessionNameForFolder(folderPath: string): string {
	let canonical: string;
	try {
		canonical = realpathSync(folderPath);
	} catch {
		canonical = folderPath;
	}
	const hash = createHash("sha1").update(canonical).digest("hex").slice(0, 8);
	return `vscode-${hash}`;
}
