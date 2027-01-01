import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Read-only probes must never hold a view open. */
export const PROBE_TIMEOUT_MS = 5_000;
/** Version and login-shell probes allow headroom for cold CLI startups. */
export const VERSION_PROBE_TIMEOUT_MS = 10_000;
/** Installs and updates talk to npm and can legitimately take minutes. */
export const MUTATING_TIMEOUT_MS = 600_000;
const STREAM_LIMIT = 1024 * 1024;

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
	/** Injectable home directory for standard installer path checks and `~` expansion. */
	homeDir?: string;
	/** Injectable so a negative-cache window can be tested without waiting. */
	now?: () => number;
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
			const { stdout } = await execFileAsync(file, args, { timeout: VERSION_PROBE_TIMEOUT_MS });
			return String(stdout);
		},
		homeDir: homedir(),
		now: () => Date.now(),
	};
}

function joinForPlatform(platform: NodeJS.Platform, ...parts: string[]): string {
	return platform === "win32" ? win32.join(...parts) : posix.join(...parts);
}

/**
 * Scans a PATH value for an executable, honouring the target platform's path
 * separator. Candidates are probed one at a time in PATH order and the scan
 * stops at the first match, so the earliest directory wins and a hit near the
 * front costs one probe instead of one per entry.
 */
export async function findOnPath(
	name: string,
	pathValue: string | undefined,
	exists: (candidate: string) => Promise<boolean>,
	platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
	if (!pathValue) return undefined;
	const separator = platform === "win32" ? ";" : ":";
	const extensions = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

	const candidates: string[] = [];
	for (const directory of pathValue.split(separator)) {
		if (!directory) continue;
		for (const extension of extensions) {
			candidates.push(joinForPlatform(platform, directory, `${name}${extension}`));
		}
	}

	for (const candidate of candidates) {
		if (await exists(candidate)) return candidate;
	}
	return undefined;
}

function isExplicitPath(value: string): boolean {
	return (
		value === "~" ||
		value.startsWith("~/") ||
		value.startsWith("~\\") ||
		value.startsWith("./") ||
		value.startsWith(".\\") ||
		value.startsWith("/") ||
		value.startsWith("\\") ||
		value.includes("/") ||
		value.includes("\\") ||
		/^[A-Za-z]:/.test(value)
	);
}

function expandTilde(value: string, home: string, platform: NodeJS.Platform): string {
	if (value === "~") return home;
	if (value.startsWith("~/") || value.startsWith("~\\")) {
		return joinForPlatform(platform, home, value.slice(2));
	}
	return value;
}

/** Standard directories used by the official Pi-Bolt installers outside GUI PATH. */
export function standardPiBoltCandidates(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
	home: string,
): string[] {
	const candidates: string[] = [];
	const installEnv = env.PIBOLT_INSTALL?.trim();
	if (platform === "win32") {
		if (installEnv) {
			candidates.push(joinForPlatform(platform, installEnv, "pi-bolt.exe"));
			candidates.push(joinForPlatform(platform, installEnv, "pi-bolt-win32-x64", "pi-bolt.exe"));
		}
		if (home) {
			candidates.push(joinForPlatform(platform, home, ".pi-bolt", "pi-bolt-win32-x64", "pi-bolt.exe"));
			candidates.push(joinForPlatform(platform, home, ".pi-bolt", "pi-bolt-win32-x64-jit", "pi-bolt.exe"));
			candidates.push(joinForPlatform(platform, home, ".pi-bolt", "pi-bolt.exe"));
		}
		return candidates;
	}
	if (installEnv) {
		candidates.push(joinForPlatform(platform, installEnv, "pi-bolt"));
	}
	if (home) {
		candidates.push(joinForPlatform(platform, home, ".local", "bin", "pi-bolt"));
		candidates.push(joinForPlatform(platform, home, ".pi-bolt", "pi-bolt"));
	}
	return candidates;
}

function shellArgToken(name: string): string {
	if (/^[A-Za-z0-9._-]+$/.test(name)) return name;
	return `'${name.replace(/'/g, "'\\''")}'`;
}

function shellProbe(
	commands: readonly string[],
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
): { file: string; args: string[] } {
	if (platform === "win32") {
		if (commands.length === 1) {
			return { file: "cmd.exe", args: ["/c", "where", commands[0]] };
		}
		return { file: "cmd.exe", args: ["/c", commands.map((cmd) => `where ${cmd}`).join(" || ")] };
	}
	const shell = platform === "darwin" ? "/bin/zsh" : env.SHELL || "/bin/bash";
	const script = commands.map((cmd) => `command -v ${shellArgToken(cmd)}`).join(" || ");
	return { file: shell, args: ["-lic", script] };
}

function firstLine(output: string): string | undefined {
	const line = output
		.split(/\r?\n/)
		.map((entry) => entry.trim())
		.find((entry) => entry.length > 0);
	return line;
}

/** A failed lookup costs a login-shell spawn; do not repeat it immediately. */
const NOT_FOUND_TTL_MS = 5_000;

/**
 * Resolves the pi / pi-bolt executable once per window per effective setting
 * pair. Explicit overrides (`pi.executablePath` or `sidekick.executable`) are
 * strict and never fall back to the other runtime. Default discovery prefers
 * `pi-bolt` (PATH -> standard installer directories) before `pi` (PATH), then
 * falls back to a single login-shell probe.
 */
export class PiExecutableResolver {
	private cached: string | undefined;
	private cachedKey: string | undefined;
	private inFlight: Promise<string> | undefined;
	private inFlightKey: string | undefined;
	private failed: { at: number; key: string; error: Error } | undefined;
	private generation = 0;

	constructor(private readonly deps: ExecutableDeps = defaultDeps()) {}

	invalidate(): void {
		this.cached = undefined;
		this.cachedKey = undefined;
		this.failed = undefined;
		this.inFlight = undefined;
		this.inFlightKey = undefined;
		this.generation += 1;
	}

	private now(): number {
		return (this.deps.now ?? Date.now)();
	}

	private home(): string {
		return this.deps.homeDir ?? this.deps.env.HOME ?? this.deps.env.USERPROFILE ?? homedir();
	}

	async resolve(configuredPath: string, settingsExecutable?: string): Promise<string> {
		const vscodePath = configuredPath.trim();
		const settingsExec = (settingsExecutable ?? "").trim();
		const key = `${vscodePath}\0${settingsExec}`;

		if (this.cached && this.cachedKey === key) return this.cached;
		if (this.failed && this.failed.key === key && this.now() - this.failed.at < NOT_FOUND_TTL_MS) {
			throw this.failed.error;
		}
		if (this.inFlight && this.inFlightKey === key) return this.inFlight;

		const generation = this.generation;
		let attempt: Promise<string> | undefined;
		attempt = this.resolveUncached(vscodePath, settingsExec)
			.then((found) => {
				// A setting change during a slow login-shell probe must win.
				if (generation === this.generation) {
					this.cached = found;
					this.cachedKey = key;
					this.failed = undefined;
				}
				return found;
			})
			.catch((error: unknown) => {
				if (generation === this.generation && error instanceof PiExecutableNotFoundError) {
					this.failed = { at: this.now(), key, error };
				}
				throw error;
			})
			.finally(() => {
				if (this.inFlight === attempt) {
					this.inFlight = undefined;
					this.inFlightKey = undefined;
				}
			});

		this.inFlight = attempt;
		this.inFlightKey = key;
		return attempt;
	}

	private async probeStandardPiBolt(): Promise<string | undefined> {
		for (const candidate of standardPiBoltCandidates(this.deps.platform, this.deps.env, this.home())) {
			if (await this.deps.exists(candidate)) return candidate;
		}
		return undefined;
	}

	private async probeShell(commands: readonly string[]): Promise<string | undefined> {
		const probe = shellProbe(commands, this.deps.platform, this.deps.env);
		let probed: string | undefined;
		try {
			probed = firstLine(await this.deps.runShell(probe.file, probe.args));
		} catch {
			probed = undefined;
		}
		if (probed && (await this.deps.exists(probed))) return probed;
		return undefined;
	}

	private async resolveStrict(value: string, settingName: string): Promise<string> {
		if (isExplicitPath(value)) {
			const candidate = expandTilde(value, this.home(), this.deps.platform);
			if (await this.deps.exists(candidate)) return candidate;
			throw new PiExecutableNotFoundError(
				`Could not find configured executable "${value}" from "${settingName}". Update or clear "${settingName}".`,
			);
		}

		const onPath = await findOnPath(value, this.deps.env.PATH, this.deps.exists, this.deps.platform);
		if (onPath) return onPath;

		if (value === "pi-bolt") {
			const standard = await this.probeStandardPiBolt();
			if (standard) return standard;
		}

		const probed = await this.probeShell([value]);
		if (probed) return probed;

		throw new PiExecutableNotFoundError(
			`Could not find configured command "${value}" from "${settingName}". Install "${value}", or update or clear "${settingName}".`,
		);
	}

	private async resolveUncached(vscodePath: string, settingsExec: string): Promise<string> {
		if (vscodePath.length > 0) {
			return this.resolveStrict(vscodePath, "pi.executablePath");
		}
		if (settingsExec.length > 0) {
			return this.resolveStrict(settingsExec, "sidekick.executable");
		}

		const piBoltOnPath = await findOnPath("pi-bolt", this.deps.env.PATH, this.deps.exists, this.deps.platform);
		if (piBoltOnPath) return piBoltOnPath;

		const piBoltStandard = await this.probeStandardPiBolt();
		if (piBoltStandard) return piBoltStandard;

		const piOnPath = await findOnPath("pi", this.deps.env.PATH, this.deps.exists, this.deps.platform);
		if (piOnPath) return piOnPath;

		const probed = await this.probeShell(["pi-bolt", "pi"]);
		if (probed) return probed;

		throw new PiExecutableNotFoundError(
			'Could not find pi-bolt or pi. Set "pi.executablePath" in VS Code settings or "sidekick.executable" in global Pi settings, or make sure pi-bolt or pi is on your PATH.',
		);
	}
}

/** Structural form of vscode.CancellationToken, so this module stays UI-free. */
export interface CancellationLike {
	readonly isCancellationRequested: boolean;
	onCancellationRequested(listener: () => void): { dispose(): void };
}

/** How long a terminated process group gets before it is killed outright. */
const KILL_GRACE_MS = 2_000;

/** A hung taskkill must not block the extension host. */
const TASKKILL_TIMEOUT_MS = 5_000;

/** Absolute System32 taskkill: a PATH-planted namesake must never run. */
function taskkillPath(): string {
	const root =
		process.env.SystemRoot?.trim() ||
		process.env.SYSTEMROOT?.trim() ||
		process.env.windir?.trim() ||
		process.env.WINDIR?.trim() ||
		"C:\\Windows";
	return win32.join(root, "System32", "taskkill.exe");
}

function signalTree(child: ChildProcess, pid: number, signal: NodeJS.Signals): void {
	if (process.platform === "win32") {
		// Windows has no process-group signal and child.kill() reaches only the
		// direct child (often a .cmd shim), leaving npm a live orphan. taskkill
		// /T walks the whole tree; /F matches child.kill()'s existing forceful
		// termination of the direct child, so descendants get no less.
		try {
			const result = spawnSync(taskkillPath(), ["/pid", String(pid), "/T", "/F"], {
				stdio: "ignore",
				timeout: TASKKILL_TIMEOUT_MS,
			});
			if (result.status === 0) return;
		} catch {
			// taskkill unavailable: fall through to the direct kill below.
		}
		try {
			child.kill(signal);
		} catch {
			// Already gone.
		}
		return;
	}
	try {
		// The child starts its own group (detached), so the signal reaches npm too.
		process.kill(-pid, signal);
	} catch {
		try {
			child.kill(signal);
		} catch {
			// Already gone.
		}
	}
}

function killProcessTree(child: ChildProcess): void {
	const pid = child.pid;
	if (pid === undefined) return;
	signalTree(child, pid, "SIGTERM");
	// taskkill /F is already final on Windows: a delayed second run could hit a
	// recycled PID and kill an unrelated tree, so no grace kill is scheduled.
	if (process.platform === "win32") return;
	// A wedged npm can ignore SIGTERM; the caller has already given up on it.
	setTimeout(() => signalTree(child, pid, "SIGKILL"), KILL_GRACE_MS).unref();
}

function collector() {
	const chunks: Buffer[] = [];
	let bytes = 0;
	return {
		push(chunk: Buffer): void {
			if (bytes >= STREAM_LIMIT) return;
			const room = STREAM_LIMIT - bytes;
			const slice = chunk.length <= room ? chunk : chunk.subarray(0, room);
			chunks.push(slice);
			bytes += slice.length;
		},
		text(): string {
			return Buffer.concat(chunks, bytes).toString("utf8");
		},
	};
}

/**
 * Runs pi / pi-bolt without a shell (except Windows `.cmd`/`.bat` shims where
 * Node requires a shell), rejecting with stderr on a non-zero exit or after
 * `timeoutMs`. Output is accumulated as buffers and decoded once.
 */
export function runPi(
	executable: string,
	args: string[],
	cwd?: string,
	timeoutMs: number = MUTATING_TIMEOUT_MS,
	cancel?: CancellationLike,
): Promise<string> {
	const label = `pi ${args[0] ?? ""}`;
	return new Promise((resolve, reject) => {
		if (cancel?.isCancellationRequested) {
			reject(new Error(`${label} was cancelled`));
			return;
		}

		const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
		const child = spawn(executable, args, {
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
			shell: needsShell,
		});
		const stdout = collector();
		const stderr = collector();
		let settled = false;
		let subscription: { dispose(): void } | undefined;
		let timer: NodeJS.Timeout | undefined;

		const finish = (action: () => void): void => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			subscription?.dispose();
			action();
		};

		subscription = cancel?.onCancellationRequested(() => {
			finish(() => {
				killProcessTree(child);
				reject(new Error(`${label} was cancelled`));
			});
		});

		timer = setTimeout(() => {
			finish(() => {
				killProcessTree(child);
				const budget = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`;
				reject(new Error(`${label} timed out after ${budget}`));
			});
		}, timeoutMs);

		child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.on("error", (error) => finish(() => reject(error)));
		child.on("close", (code) => {
			finish(() => {
				if (code === 0) {
					resolve(stdout.text());
					return;
				}
				reject(new Error(stderr.text().trim() || `pi exited with code ${code ?? "unknown"}`));
			});
		});
	});
}
