import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { sessionNameForFolder, canonicalizeFolder } from "./session-name";
import {
	checkVersion,
	createWorkspace,
	findWorkspaceForFolder,
	isServerNotRunning,
	listPanes,
	listWorkspaces,
	makeRunner,
	waitForServer,
} from "./herdr/bridge";
import type { HerdrPane, HerdrWorkspace } from "./herdr/types";
import type { RunFn } from "./herdr/runner";
import type { HerdrExecutableResolver } from "./herdr/executable";
import type { LogFn } from "./herdr/runner";
import { HerdrError } from "./herdr/runner";

export const HERDR_TERMINAL_ID_ENV = "HERDR_VSCODE_TERMINAL_ID";
export const HERDR_CONFIG_PATH_ENV = "HERDR_CONFIG_PATH";

/** A renamed binary is not detected; `herdr` is what this extension launches. */
function isHerdrShell(shellPath: string | undefined): boolean {
	if (!shellPath) return false;
	return basename(shellPath).replace(/\.(exe|cmd|bat)$/i, "") === "herdr";
}

function sessionFromShellArgs(shellArgs: unknown): string | undefined {
	if (!Array.isArray(shellArgs)) return undefined;
	const index = shellArgs.indexOf("--session");
	const value = index === -1 ? undefined : shellArgs[index + 1];
	return typeof value === "string" ? value : undefined;
}

export interface TrackedTerminal {
	terminalId: string;
	sessionName: string;
}

export interface TerminalManagerOptions {
	/** Absolute path of the shipped hidden-chrome herdr config. */
	herdrConfigPath: string;
	/** How long to wait for a freshly started server (tests use small values). */
	serverTimeoutMs?: number;
	serverPollMs?: number;
	/** Receives one line per herdr invocation plus terminal lifecycle events. */
	log?: LogFn;
	sessionNameFor?: (folderPath: string) => string;
	canonicalize?: (folderPath: string) => string;
	makeRunner?: (executable: string, session: string, log?: LogFn) => RunFn;
	bridge?: {
		checkVersion: typeof checkVersion;
		listWorkspaces: typeof listWorkspaces;
		listPanes: typeof listPanes;
		createWorkspace: typeof createWorkspace;
	};
}

/**
 * Opens herdr sessions as terminals in the editor area and reveals the live
 * one instead of duplicating it. One session per window, rooted at the first
 * workspace folder (multi-root windows do not get one session per folder).
 */
export class HerdrTerminalManager implements vscode.Disposable {
	private readonly terminals = new Map<vscode.Terminal, TrackedTerminal>();
	private readonly closeListener: vscode.Disposable;

	constructor(
		private readonly resolver: Pick<HerdrExecutableResolver, "resolve">,
		private readonly options: TerminalManagerOptions,
	) {
		this.closeListener = vscode.window.onDidCloseTerminal((terminal) => {
			this.terminals.delete(terminal);
		});
		this.adoptExistingTerminals();
	}

	private sessionNameFor(folderPath: string): string {
		return (this.options.sessionNameFor ?? sessionNameForFolder)(folderPath);
	}

	private canonicalize(folderPath: string): string {
		return (this.options.canonicalize ?? canonicalizeFolder)(folderPath);
	}

	private runnerFor(executable: string, session: string): RunFn {
		return (this.options.makeRunner ?? makeRunner)(executable, session, this.options.log);
	}

	private log(message: string): void {
		(this.options.log ?? (() => {}))(message);
	}

	private bridge() {
		return (
			this.options.bridge ?? { checkVersion, listWorkspaces, listPanes, createWorkspace }
		);
	}

	/**
	 * Terminals survive a window reload while persistent sessions are enabled,
	 * but the extension host restarts and loses the map. Rebuild it from the
	 * launch options VS Code kept: our env marker first, else an explicit
	 * --session in the shell args of a herdr shell.
	 */
	private adoptExistingTerminals(): void {
		const folders = vscode.workspace.workspaceFolders ?? [];
		const windowSession =
			folders.length > 0 ? this.sessionNameFor(folders[0].uri.fsPath) : undefined;
		for (const terminal of vscode.window.terminals) {
			if (terminal.exitStatus !== undefined) continue;
			const creationOptions = terminal.creationOptions as vscode.TerminalOptions;
			const env = creationOptions?.env as Record<string, string> | undefined;
			const sessionFromArgs = sessionFromShellArgs(creationOptions?.shellArgs);
			if (env?.[HERDR_TERMINAL_ID_ENV] !== undefined) {
				this.terminals.set(terminal, {
					terminalId: env[HERDR_TERMINAL_ID_ENV],
					sessionName: sessionFromArgs ?? windowSession ?? "",
				});
				continue;
			}
			if (isHerdrShell(creationOptions?.shellPath) && sessionFromArgs) {
				this.terminals.set(terminal, { terminalId: randomUUID(), sessionName: sessionFromArgs });
			}
		}
	}

	private liveTerminalFor(session: string): vscode.Terminal | undefined {
		for (const [terminal, tracked] of this.terminals) {
			if (terminal.exitStatus !== undefined) continue;
			if (tracked.sessionName === session) return terminal;
		}
		return undefined;
	}

	private async reportError(error: unknown): Promise<void> {
		const message = error instanceof HerdrError ? error.message : String(error);
		await vscode.window.showErrorMessage(message);
	}

	/**
	 * Opens the window's herdr terminal, or reveals it while it is alive.
	 * Returns true when a terminal is now shown.
	 */
	async openOrReveal(folderPath?: string): Promise<boolean> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		if (folders.length === 0) {
			await vscode.window.showInformationMessage(
				"Open a folder before starting a Herdr session.",
			);
			return false;
		}
		const folder = folderPath ?? folders[0].uri.fsPath;
		const canonical = this.canonicalize(folder);
		const session = this.sessionNameFor(canonical);

		const live = this.liveTerminalFor(session);
		if (live) {
			this.log(`reveal terminal for session ${session}`);
			live.show(false);
			return true;
		}

		let executable: string;
		try {
			executable = await this.resolver.resolve();
		} catch (error) {
			await this.reportError(error);
			return false;
		}
		const run = this.runnerFor(executable, session);
		const bridge = this.bridge();
		try {
			await bridge.checkVersion(run);
		} catch (error) {
			await this.reportError(error);
			return false;
		}

		// A session that was never started has no server yet: attaching starts
		// it, so launch the terminal first and wait for the server to answer.
		let panes: HerdrPane[];
		let workspaces: HerdrWorkspace[];
		try {
			[panes, workspaces] = await Promise.all([
				bridge.listPanes(run),
				bridge.listWorkspaces(run),
			]);
		} catch (error) {
			if (!isServerNotRunning(error)) {
				await this.reportError(error);
				return false;
			}
			const terminal = this.launchTerminal(executable, folder, session);
			terminal.show(false);
			try {
				await waitForServer(run, {
					timeoutMs: this.options.serverTimeoutMs,
					intervalMs: this.options.serverPollMs,
				});
				[panes, workspaces] = await Promise.all([
					bridge.listPanes(run),
					bridge.listWorkspaces(run),
				]);
			} catch (waitError) {
				await this.reportError(waitError);
				return false;
			}
		}

		const terminal = this.liveTerminalFor(session) ?? this.launchTerminal(executable, folder, session);
		terminal.show(false);
		try {
			if (!findWorkspaceForFolder(panes, workspaces, canonical)) {
				await bridge.createWorkspace(run, canonical);
				this.log(`created workspace for ${canonical} in session ${session}`);
			} else {
				this.log(`workspace for ${canonical} already exists in session ${session}`);
			}
		} catch (error) {
			await this.reportError(error);
			return false;
		}
		return true;
	}

	private launchTerminal(executable: string, folder: string, session: string): vscode.Terminal {
		this.log(`open terminal for session ${session} (folder ${folder})`);
		const terminalId = randomUUID();
		const terminal = vscode.window.createTerminal({
			shellPath: executable,
			shellArgs: ["--session", session],
			cwd: folder,
			location: vscode.TerminalLocation.Editor,
			env: {
				[HERDR_TERMINAL_ID_ENV]: terminalId,
				[HERDR_CONFIG_PATH_ENV]: this.options.herdrConfigPath,
			},
		});
		this.terminals.set(terminal, { terminalId, sessionName: session });
		return terminal;
	}

	dispose(): void {
		this.closeListener.dispose();
		this.terminals.clear();
	}
}

export function configuredExecutablePath(): string {
	return vscode.workspace.getConfiguration("herdr").get<string>("executablePath", "");
}
