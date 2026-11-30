import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Lowest herdr release the extension's CLI surface is verified against. */
export const MIN_HERDR_VERSION = "0.9.5";

export type HerdrErrorKind = "missing-binary" | "incompatible-version" | "herdr-error";

export class HerdrError extends Error {
	readonly kind: HerdrErrorKind;
	readonly code?: string;

	constructor(kind: HerdrErrorKind, message: string, code?: string) {
		super(message);
		this.name = "HerdrError";
		this.kind = kind;
		this.code = code;
	}
}

/** Runs herdr and resolves stdout. Injectable so tests can use fakes. */
export type RunFn = (args: string[]) => Promise<string>;

export type LogFn = (message: string) => void;

const noopLog: LogFn = () => {};

const RUN_TIMEOUT_MS = 15_000;

function isMissingBinary(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === "ENOENT"
	);
}

function outputOf(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	// herdr prints successful responses on stdout and failure envelopes on
	// stderr (exit 1); accept either so structured errors survive.
	for (const key of ["stdout", "stderr"] as const) {
		const value = (error as Record<string, unknown>)[key];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return undefined;
}

/** Default runner: `executable --session <name> ...args`, session-scoped. */
export function makeRunner(executable: string, session: string, log: LogFn = noopLog): RunFn {
	return async (args: string[]): Promise<string> => {
		const started = Date.now();
		const label = `herdr ${args.join(" ")}`;
		try {
			const { stdout } = await execFileAsync(executable, ["--session", session, ...args], {
				timeout: RUN_TIMEOUT_MS,
			});
			log(`${label} -> ok (${Date.now() - started}ms)`);
			return String(stdout);
		} catch (error) {
			if (isMissingBinary(error)) {
				log(`${label} -> missing binary (${Date.now() - started}ms)`);
				throw new HerdrError(
					"missing-binary",
					`The herdr executable was not found at ${executable}. Install herdr 0.9.5 or newer and make sure it is on PATH.`,
				);
			}
			// herdr reports failures as JSON error envelopes; surface those
			// before falling back to a transport-level error.
			const output = outputOf(error);
			if (output !== undefined) {
				log(`${label} -> error envelope (${Date.now() - started}ms)`);
				return output;
			}
			log(`${label} -> transport error (${Date.now() - started}ms)`);
			throw new HerdrError(
				"herdr-error",
				`herdr failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	};
}

interface HerdrEnvelope<T> {
	id: string;
	result?: T;
	error?: { code: string; message: string };
}

/** Unwraps a herdr CLI JSON envelope, throwing HerdrError on any failure. */
export function parseResponse<T>(stdout: string, method: string): T {
	let envelope: HerdrEnvelope<T>;
	try {
		envelope = JSON.parse(stdout) as HerdrEnvelope<T>;
	} catch {
		throw new HerdrError("herdr-error", `herdr ${method} returned output that is not JSON.`);
	}
	if (envelope.error !== undefined) {
		throw new HerdrError(
			"herdr-error",
			`herdr ${method} failed (${envelope.error.code}): ${envelope.error.message}`,
			envelope.error.code,
		);
	}
	if (envelope.result === undefined) {
		throw new HerdrError("herdr-error", `herdr ${method} returned no result.`);
	}
	return envelope.result;
}

function parseVersion(text: string): [number, number, number] | undefined {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isBelowMinimum(version: [number, number, number]): boolean {
	const [major, minor, patch] = version;
	const [minMajor, minMinor, minPatch] = MIN_HERDR_VERSION.split(".").map(Number);
	if (major !== minMajor) return major < minMajor;
	if (minor !== minMinor) return minor < minMinor;
	return patch < minPatch;
}

/** Checks the binary reports at least MIN_HERDR_VERSION. Throws otherwise. */
export async function checkVersion(run: RunFn): Promise<string> {
	const output = await run(["--version"]);
	const version = parseVersion(output);
	if (version === undefined) return output.trim();
	if (isBelowMinimum(version)) {
		const found = version.join(".");
		throw new HerdrError(
			"incompatible-version",
			`herdr ${found} is too old: this extension needs herdr ${MIN_HERDR_VERSION} or newer.`,
		);
	}
	return output.trim();
}
