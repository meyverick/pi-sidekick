import { execFile, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 5000;

export class PiExecutableNotFoundError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PiExecutableNotFoundError";
	}
}

export interface ExecutableDeps {
	env: NodeJS.ProcessEnv;
	platform: NodeJS.Platform;
	exists: (candidate: string) => Promise<boolean>;
	runShell: (file: string, args: string[]) => Promise<string>;
}

export function defaultDeps(): ExecutableDeps {
	return {
		env: process.env,
		platform: process.platform,
		exists: async (candidate) => {
			try {
				await access(candidate, constants.X_OK);
				return true;
			} catch {
				return false;
			}
		},
		runShell: async (file, args) => {
			const stdout = await execFileAsync(file, args, { timeout: PROBE_TIMEOUT_MS });
			return String(stdout);
		},
	};
}

/** Scans a PATH value for an executable, honouring the platform separator. */
export async function findOnPath(
	name: string,
	pathValue: string | undefined,
	exists: (candidate: string) => Promise<boolean>,
	platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
	if (!pathValue) return undefined;
	const extensions = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
	for (const directory of pathValue.split(delimiter)) {
		if (!directory) continue;
		for (const extension of extensions) {
			const candidate = join(directory, `${name}${extension}`);
			if (await exists(candidate)) return candidate;
		}
	}
	return undefined;
}

function shellProbe(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): { file: string; args: string[] } {
	if (platform === "win32") return { file: "cmd.exe", args: ["/c", "where", "pi"] };
	const shell = platform === "darwin" ? "/bin/zsh" : env.SHELL || "/bin/bash";
	return { file: shell, args: ["-lic", "command -v pi"] };
}

function firstLine(output: string): string | undefined {
	const line = output
		.split(/\r?\n/)
		.map((entry) => entry.trim())
		.find((entry) => entry.length > 0);
	return line;
}

/**
 * Resolves the pi executable once per window. The login-shell probe costs
 * seconds, so a success is cached and reused; a failure is not cached, so
 * installing pi later recovers without reloading the window.
 */
export class PiExecutableResolver {
	private cached: string | undefined;

	constructor(private readonly deps: ExecutableDeps = defaultDeps()) {}

	invalidate(): void {
		this.cached = undefined;
	}

	async resolve(configuredPath: string): Promise<string> {
		if (this.cached) return this.cached;

		const configured = configuredPath.trim();
		if (configured.length > 0 && (await this.deps.exists(configured))) {
			this.cached = configured;
			return configured;
		}

		const onPath = await findOnPath("pi", this.deps.env.PATH, this.deps.exists, this.deps.platform);
		if (onPath) {
			this.cached = onPath;
			return onPath;
		}

		const probe = shellProbe(this.deps.platform, this.deps.env);
		let probed: string | undefined;
		try {
			probed = firstLine(await this.deps.runShell(probe.file, probe.args));
		} catch {
			probed = undefined;
		}
		if (probed && (await this.deps.exists(probed))) {
			this.cached = probed;
			return probed;
		}

		const attempted = configured.length > 0 ? `Configured path: ${configured}. ` : "";
		throw new PiExecutableNotFoundError(
			`Could not find the pi executable. ${attempted}Set "pi.executablePath" to its location, or make sure pi is on your PATH.`,
		);
	}
}

/** Runs pi without a shell, rejecting with pi's own stderr on a non-zero exit. */
export function runPi(executable: string, args: string[], cwd?: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(executable, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
		const limit = 1024 * 1024;
		let stdout = "";
		let stderr = "";

		const collect = (target: string, chunk: Buffer): string => {
			const next = target + chunk.toString("utf8");
			return next.length > limit ? next.slice(0, limit) : next;
		};

		child.stdout?.on("data", (chunk: Buffer) => {
			stdout = collect(stdout, chunk);
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr = collect(stderr, chunk);
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) {
				resolve(stdout);
				return;
			}
			reject(new Error(stderr.trim() || `pi exited with code ${code ?? "unknown"}`));
		});
	});
}
