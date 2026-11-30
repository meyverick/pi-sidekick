import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Resolves the herdr executable: configured path first, then PATH, then a
 * login-shell probe (which sees the user's interactive PATH). Successes are
 * cached; failures are not, so installing herdr later recovers without a
 * window reload. Mirrors the pi-vscode resolver shape.
 */
export class HerdrExecutableResolver {
	private cached: string | undefined;

	/** Configured `herdr.executablePath`, empty when unset. */
	constructor(private readonly configuredPath: () => string = () => "") {}

	invalidate(): void {
		this.cached = undefined;
	}

	async resolve(): Promise<string> {
		if (this.cached) return this.cached;
		const configured = this.configuredPath().trim();
		if (configured) {
			if (await isExecutable(configured)) {
				this.cached = configured;
				return configured;
			}
			throw new Error(
				`The configured herdr executable was not found at ${configured}. Fix herdr.executablePath or clear it to resolve from PATH.`,
			);
		}
		const fromPath = await findOnPath("herdr", process.env.PATH);
		if (fromPath) {
			this.cached = fromPath;
			return fromPath;
		}
		const fromShell = await probeLoginShell();
		if (fromShell) {
			this.cached = fromShell;
			return fromShell;
		}
		throw new Error(
			"herdr was not found on PATH. Install herdr 0.9.5 or newer, or set herdr.executablePath.",
		);
	}
}

async function isExecutable(candidate: string): Promise<boolean> {
	try {
		await access(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

async function findOnPath(name: string, pathValue: string | undefined): Promise<string | undefined> {
	if (!pathValue) return undefined;
	const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
	for (const directory of pathValue.split(delimiter)) {
		if (!directory) continue;
		for (const extension of extensions) {
			const candidate = join(directory, `${name}${extension}`);
			if (await isExecutable(candidate)) return candidate;
		}
	}
	return undefined;
}

async function probeLoginShell(): Promise<string | undefined> {
	const shell = process.platform === "darwin" ? "/bin/zsh" : process.env.SHELL || "/bin/bash";
	const probe = process.platform === "win32" ? { file: "cmd.exe", args: ["/c", "where", "herdr"] } : { file: shell, args: ["-lic", "command -v herdr"] };
	try {
		const stdout = await execFileAsync(probe.file, probe.args, { timeout: PROBE_TIMEOUT_MS });
		const line = String(stdout)
			.split(/\r?\n/)
			.map((entry) => entry.trim())
			.find((entry) => entry.length > 0);
		return line;
	} catch {
		return undefined;
	}
}
