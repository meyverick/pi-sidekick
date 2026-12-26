import * as vscode from "vscode";
import { messageOf } from "./errors";
import {
	runPi,
	MUTATING_TIMEOUT_MS,
	VERSION_PROBE_TIMEOUT_MS,
	type PiExecutableResolver,
} from "./pi/executable";
import { getAgentDir, getGlobalSettingsPath, getWorkspaceSettingsPath } from "./pi/paths";
import { listPackages, type PiPackageEntry, type PiRuntime } from "./pi/settings";
import type { SessionTerminalManager } from "./terminal-manager";
import {
	compareVersions,
	createPiBoltReleaseFetcher,
	createRegistryFetcher,
	findUpdatesWithStatus,
	inferRuntimeFromExecutable,
	parseRuntimeVersion,
	updateKey,
	type FetchLatest,
	type UpdateInfo,
	type ValidatorStore,
} from "./pi/updates";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

/** Successful update checks stay fresh for 30 minutes before re-checking on view open. */
export const UPDATE_TTL_MS = 30 * 60 * 1000;
/** Failed checks wait 60 seconds before automatically retrying on view open. */
export const RETRY_COOLDOWN_MS = 60 * 1000;

export interface InvalidateOptions {
	resetState?: boolean;
}

export interface UpdateStatus {
	readonly onDidChange: vscode.Event<void>;
	/** Set when a newer pi / pi-bolt CLI is published than the one installed. */
	readonly pi: UpdateInfo | undefined;
	/** Runtime confirmed from `--version` (or inferred from the resolved executable). */
	readonly runtime: PiRuntime | undefined;
	package(entry: PiPackageEntry): UpdateInfo | undefined;
	/** Starts a check if none is fresh, none is running, and any failure cooldown has elapsed. */
	ensureChecked(): void;
	/** Forces a fresh check, used after install/update/refresh or executable config changes. */
	invalidate(options?: InvalidateOptions): void;
	dispose(): void;
}

export interface UpdateServiceDeps {
	resolver: PiExecutableResolver;
	configuredPath: () => string;
	settingsExecutable?: () => Promise<string | undefined>;
	workspaceRoot?: () => string | undefined;
	fetchLatest?: FetchLatest;
	fetchLatestPiBolt?: () => Promise<string | undefined>;
	/** Kept across windows so an unchanged manifest costs a 304. */
	validators?: ValidatorStore;
	readPiVersion?: (executable: string) => Promise<string | undefined>;
	now?: () => number;
	ttlMs?: number;
	retryCooldownMs?: number;
}

type CliProbeResult =
	| { ok: true; runtime: PiRuntime; info: UpdateInfo | undefined }
	| { ok: false; runtime?: PiRuntime };

/**
 * Detects available updates for pi / pi-bolt itself and for installed packages.
 * Results are cached with TTL freshness and retry cooldowns, and transient
 * failures preserve previously confirmed update badges rather than wiping them.
 */
export class UpdateService implements UpdateStatus, vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChange = this.emitter.event;

	private piInfo: UpdateInfo | undefined;
	private detectedRuntime: PiRuntime | undefined;
	private readonly packageUpdates = new Map<string, UpdateInfo>();
	private running: Promise<void> | undefined;
	private rerun = false;
	private disposed = false;
	private lastSucceededAt: number | undefined;
	private lastFailedAt: number | undefined;
	private generation = 0;

	private readonly fetchLatest: FetchLatest;
	private readonly fetchLatestPiBolt: () => Promise<string | undefined>;
	private readonly readPiVersion: (executable: string) => Promise<string | undefined>;
	private readonly now: () => number;
	private readonly ttlMs: number;
	private readonly retryCooldownMs: number;

	constructor(private readonly deps: UpdateServiceDeps) {
		this.fetchLatest = deps.fetchLatest ?? createRegistryFetcher(globalThis.fetch.bind(globalThis), deps.validators);
		this.fetchLatestPiBolt =
			deps.fetchLatestPiBolt ?? createPiBoltReleaseFetcher(globalThis.fetch.bind(globalThis), this.fetchLatest);
		this.readPiVersion =
			deps.readPiVersion ??
			(async (executable) => runPi(executable, ["--version"], undefined, VERSION_PROBE_TIMEOUT_MS));
		this.now = deps.now ?? (() => Date.now());
		this.ttlMs = deps.ttlMs ?? UPDATE_TTL_MS;
		this.retryCooldownMs = deps.retryCooldownMs ?? RETRY_COOLDOWN_MS;
	}

	get pi(): UpdateInfo | undefined {
		return this.piInfo;
	}

	get runtime(): PiRuntime | undefined {
		return this.detectedRuntime;
	}

	package(entry: PiPackageEntry): UpdateInfo | undefined {
		return this.packageUpdates.get(updateKey(entry.scope, entry.source));
	}

	ensureChecked(): void {
		if (this.running || this.disposed) return;
		const now = this.now();
		if (this.lastSucceededAt !== undefined && now - this.lastSucceededAt < this.ttlMs) return;
		if (this.lastFailedAt !== undefined && now - this.lastFailedAt < this.retryCooldownMs) return;
		this.start();
	}

	/** Starts a fresh check now (bypassing TTL/cooldown), or queues one more after the running check finishes. */
	invalidate(options?: InvalidateOptions): void {
		if (this.disposed) return;
		if (options?.resetState) {
			this.generation += 1;
			this.piInfo = undefined;
			this.detectedRuntime = undefined;
			this.lastSucceededAt = undefined;
			this.lastFailedAt = undefined;
			this.emitter.fire();
		}
		if (this.running) {
			this.rerun = true;
			return;
		}
		this.start();
	}

	dispose(): void {
		this.disposed = true;
		this.rerun = false;
		this.emitter.dispose();
		this.packageUpdates.clear();
	}

	private start(): void {
		this.running = this.check()
			.catch(() => {
				if (!this.disposed) this.lastFailedAt = this.now();
			})
			.finally(() => {
				this.running = undefined;
				if (this.rerun && !this.disposed) {
					this.rerun = false;
					this.start();
				}
			});
	}

	private async checkCli(executable: string): Promise<CliProbeResult> {
		let rawOutput: string | undefined;
		try {
			rawOutput = await this.readPiVersion(executable);
		} catch {
			return { ok: false };
		}
		if (!rawOutput) return { ok: false };

		const parsed = parseRuntimeVersion(rawOutput);
		if (!parsed) return { ok: false };

		const latest =
			parsed.runtime === "pi-bolt" ? await this.fetchLatestPiBolt() : await this.fetchLatest(PI_PACKAGE);
		if (!latest) return { ok: false, runtime: parsed.runtime };

		return {
			ok: true,
			runtime: parsed.runtime,
			info: compareVersions(parsed.version, latest) < 0 ? { installed: parsed.version, latest } : undefined,
		};
	}

	private async check(): Promise<void> {
		const generation = this.generation;
		let executable: string;
		try {
			const settingsExec = await this.deps.settingsExecutable?.();
			executable = await this.deps.resolver.resolve(this.deps.configuredPath(), settingsExec);
		} catch {
			if (!this.disposed && generation === this.generation) {
				this.lastFailedAt = this.now();
			}
			return;
		}

		const cliResult = await this.checkCli(executable);
		const effectiveRuntime: PiRuntime = cliResult.runtime ?? inferRuntimeFromExecutable(executable);

		const agentDir = getAgentDir();
		const cwd = this.deps.workspaceRoot?.();
		const entries = await listPackages({
			globalSettings: getGlobalSettingsPath(agentDir),
			workspaceSettings: cwd ? getWorkspaceSettingsPath(cwd) : undefined,
			runtime: effectiveRuntime,
		});

		const pkgResult = await findUpdatesWithStatus(entries, {
			agentDir,
			cwd,
			fetchLatest: this.fetchLatest,
		});

		if (this.disposed || generation !== this.generation) return;

		this.detectedRuntime = effectiveRuntime;
		if (cliResult.ok) {
			this.piInfo = cliResult.info;
		}

		const activeKeys = new Set(entries.map((entry) => updateKey(entry.scope, entry.source)));
		for (const existingKey of [...this.packageUpdates.keys()]) {
			if (!activeKeys.has(existingKey)) this.packageUpdates.delete(existingKey);
		}
		for (const checkedKey of pkgResult.checkedKeys) {
			const updated = pkgResult.updates.get(checkedKey);
			if (updated) this.packageUpdates.set(checkedKey, updated);
			else this.packageUpdates.delete(checkedKey);
		}
		// Keys in pkgResult.failedKeys preserve any previously confirmed update status.

		if (cliResult.ok && pkgResult.failedKeys.size === 0) {
			this.lastSucceededAt = this.now();
			this.lastFailedAt = undefined;
		} else {
			this.lastFailedAt = this.now();
		}

		this.emitter.fire();
	}
}

/** `pi update` / `pi-bolt update` with no target updates the CLI itself. */
export function updatePi(deps: {
	resolver: PiExecutableResolver;
	configuredPath: () => string;
	settingsExecutable?: () => Promise<string | undefined>;
	updates: UpdateStatus;
	terminals: SessionTerminalManager;
}): Thenable<void> {
	return (async () => {
		if (deps.terminals.hasRunningSessions()) {
			void vscode.window.showWarningMessage(
				"Close the open pi session tabs before updating pi. A running session keeps the old code and can break if files are replaced underneath it.",
			);
			return;
		}

		let executable: string;
		try {
			const settingsExec = await deps.settingsExecutable?.();
			executable = await deps.resolver.resolve(deps.configuredPath(), settingsExec);
		} catch (error) {
			void vscode.window.showErrorMessage(messageOf(error));
			return;
		}

		await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: "Updating pi…", cancellable: true },
			async (_progress, token) => {
				try {
					await runPi(executable, ["update"], undefined, MUTATING_TIMEOUT_MS, token);
					deps.updates.invalidate();
					void vscode.window.showInformationMessage("Pi updated. Restart open sessions to use the new version.");
				} catch (error) {
					if (token.isCancellationRequested) {
						void vscode.window.showWarningMessage("Pi update cancelled.");
						return;
					}
					void vscode.window.showErrorMessage(`Update failed: ${messageOf(error)}`);
				}
			},
		);
	})();
}
