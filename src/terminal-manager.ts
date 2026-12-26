import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { sessionArgs, type SessionLaunchMode } from "./pi/commands";
import type { PiExecutableResolver } from "./pi/executable";
import { forgetTerminalReport, readTerminalReport, sweepTerminalReports } from "./pi/identity-report";

export interface OpenSessionInput {
	cwd: string;
	label: string;
	/** Absolute path of the session file to resume; omit to start a new session. */
	sessionFile?: string;
	/** Start the session as a pi-team lead coordinator (`--lead`). */
	lead?: boolean;
	/** Launch mode (`plain`, `lead`, or `relay`); takes precedence over `lead`. */
	mode?: SessionLaunchMode;
}

function sessionFileFrom(args: readonly string[]): string | undefined {
	const index = args.indexOf("--session");
	return index === -1 ? undefined : args[index + 1];
}

function launchModeFromArgs(args: readonly string[] | undefined): SessionLaunchMode {
	if (!args) return "plain";
	if (args.includes("--relay")) return "relay";
	if (args.includes("--lead")) return "lead";
	return "plain";
}

function requestedModeOf(input: OpenSessionInput): SessionLaunchMode {
	return input.mode ?? (input.lead ? "lead" : "plain");
}

const PI_SHELL_NAMES = new Set(["pi", "pi-bolt", "pi-bin"]);

/** Recognizes stock `pi`, `pi-bolt`, and compiled `pi-bin` binaries (with Windows extensions). */
export function isPiShell(shellPath: string | undefined): boolean {
	if (!shellPath) return false;
	const name = basename(shellPath.replace(/\\/g, "/"))
		.replace(/\.(exe|cmd|bat)$/i, "")
		.toLowerCase();
	return PI_SHELL_NAMES.has(name);
}

/**
 * Opens pi / pi-bolt sessions as terminals in the editor area, so they share the
 * tab strip with files, and keeps the set needed to broadcast `/reload`.
 */
export interface TrackedTerminal {
	terminalId: string;
	/** The file the terminal was launched with; the fallback when no report exists. */
	sessionFile?: string;
	/** Launch mode recorded at open or re-adoption time. */
	mode: SessionLaunchMode;
}

export class SessionTerminalManager implements vscode.Disposable {
	private readonly terminals = new Map<vscode.Terminal, TrackedTerminal>();
	private readonly pendingOpens = new Map<string, Promise<void>>();
	private readonly closeListener: vscode.Disposable;

	constructor(
		private readonly resolver: PiExecutableResolver,
		private readonly identityDir: string,
		private readonly bridgePath: string,
		private readonly settingsExecutable: () => Promise<string | undefined> = async () => undefined,
	) {
		this.closeListener = vscode.window.onDidCloseTerminal((terminal) => {
			const tracked = this.terminals.get(terminal);
			if (!tracked) return;
			this.terminals.delete(terminal);
			forgetTerminalReport(this.identityDir, tracked.terminalId);
		});
		// A window that dies without closing its terminals leaves their reports behind.
		sweepTerminalReports(this.identityDir);
		this.adoptExistingTerminals();
	}

	/**
	 * Terminals survive a window reload when persistent sessions are enabled, but
	 * this extension host restarts and loses the map. Rebuild it from the launch
	 * options VS Code kept, so reloaded sessions are still guarded against rename
	 * and still receive `/reload`.
	 */
	private adoptExistingTerminals(): void {
		for (const terminal of vscode.window.terminals) {
			if (terminal.exitStatus !== undefined) continue;

			const options = terminal.creationOptions as vscode.TerminalOptions;
			const args = Array.isArray(options?.shellArgs) ? options.shellArgs : undefined;
			const mode = launchModeFromArgs(args);
			const env = options?.env as Record<string, string | null | undefined> | undefined;
			const launchedId = env?.PI_VSCODE_TERMINAL_ID ?? undefined;
			if (launchedId) {
				const reported = readTerminalReport(this.identityDir, launchedId)?.sessionFile;
				this.terminals.set(terminal, { terminalId: launchedId, sessionFile: reported, mode });
				continue;
			}

			const sessionFile = args ? sessionFileFrom(args) : undefined;
			if (sessionFile) {
				this.terminals.set(terminal, { terminalId: randomUUID(), sessionFile, mode });
				continue;
			}
			if (isPiShell(options?.shellPath)) this.terminals.set(terminal, { terminalId: randomUUID(), mode });
		}
	}

	/** The session this terminal reports it has open, or the one it launched with. */
	private runningSession(tracked: TrackedTerminal): string | undefined {
		return readTerminalReport(this.identityDir, tracked.terminalId)?.sessionFile ?? tracked.sessionFile;
	}

	async open(input: OpenSessionInput): Promise<void> {
		const executable = await this.resolver.resolve(configuredExecutablePath(), await this.settingsExecutable());
		const mode = requestedModeOf(input);
		const terminalId = randomUUID();
		// No `name`: VS Code only listens to the shell's title sequence when the
		// extension leaves the title alone, and pi sets it to the session name.
		const terminal = vscode.window.createTerminal({
			shellPath: executable,
			shellArgs: [...sessionArgs(input.sessionFile, { mode }), "-e", this.bridgePath],
			cwd: input.cwd,
			iconPath: new vscode.ThemeIcon("hubot"),
			location: vscode.TerminalLocation.Editor,
			env: { PI_VSCODE_TERMINAL_ID: terminalId, PI_VSCODE_IDENTITY_DIR: this.identityDir },
		});
		this.terminals.set(terminal, { terminalId, sessionFile: input.sessionFile, mode });
		terminal.show(false);
	}

	/** The live terminal running that session file, oldest first. */
	private findSessionTerminal(sessionFile: string):
		| { terminal: vscode.Terminal; tracked: TrackedTerminal }
		| undefined {
		for (const [terminal, tracked] of this.terminals) {
			if (terminal.exitStatus !== undefined) continue;
			if (this.runningSession(tracked) !== sessionFile) continue;
			return { terminal, tracked };
		}
		return undefined;
	}

	private focusTerminal(terminal: vscode.Terminal): void {
		try {
			terminal.show(false);
		} catch {
			// The terminal is gone; the session is still on disk.
		}
	}

	/**
	 * A session file has one terminal, whatever mode it was started in: two
	 * processes appending to one file interleave writes. The mode is only
	 * explained, never used to open a second tab.
	 */
	private explainModeMismatch(tracked: TrackedTerminal, input: OpenSessionInput): void {
		const runningMode = tracked.mode;
		const requestedMode = requestedModeOf(input);
		if (runningMode === requestedMode) return;
		void vscode.window.showInformationMessage(
			`This session is already open as a ${runningMode} session. Close its terminal to restart it as a ${requestedMode} session.`,
		);
	}

	/**
	 * Reveals and focuses the first terminal running that session file.
	 * Insertion order wins, so the oldest tab is focused when duplicates exist.
	 * Returns true when a terminal was focused.
	 */
	focusSession(sessionFile: string): boolean {
		const running = this.findSessionTerminal(sessionFile);
		if (!running) return false;
		this.focusTerminal(running.terminal);
		return true;
	}

	/**
	 * Focuses the terminal running that session, opening one only when none
	 * does. Two quick activations share one in-flight open, so exactly one
	 * terminal is created. Inputs without a session file always open.
	 */
	async openOrFocus(input: OpenSessionInput): Promise<void> {
		if (!input.sessionFile) {
			await this.open(input);
			return;
		}
		const running = this.findSessionTerminal(input.sessionFile);
		if (running) {
			this.focusTerminal(running.terminal);
			this.explainModeMismatch(running.tracked, input);
			return;
		}
		const inFlight = this.pendingOpens.get(input.sessionFile);
		if (inFlight) {
			await inFlight;
			const opened = this.findSessionTerminal(input.sessionFile);
			if (opened) {
				this.focusTerminal(opened.terminal);
				this.explainModeMismatch(opened.tracked, input);
				return;
			}
			await this.openOrFocus(input);
			return;
		}
		const task = this.open(input);
		this.pendingOpens.set(input.sessionFile, task);
		try {
			await task;
		} finally {
			this.pendingOpens.delete(input.sessionFile);
		}
	}

	/** True when this window still runs that exact session file. */
	isSessionOpen(sessionFile: string): boolean {
		for (const [terminal, tracked] of this.terminals) {
			if (terminal.exitStatus !== undefined) continue;
			if (this.runningSession(tracked) === sessionFile) return true;
		}
		return false;
	}

	/** True while at least one tracked terminal still has a live process. */
	hasRunningSessions(): boolean {
		for (const terminal of this.terminals.keys()) {
			if (terminal.exitStatus === undefined) return true;
		}
		return false;
	}

	/** Best effort: a terminal that already exited must not fail the caller. */
	reloadSessions(): void {
		for (const terminal of this.terminals.keys()) {
			if (terminal.exitStatus !== undefined) continue;
			try {
				terminal.sendText("/reload", true);
			} catch {
				// The terminal is gone; the session is still on disk.
			}
		}
	}

	dispose(): void {
		this.closeListener.dispose();
		this.terminals.clear();
	}
}

export function configuredExecutablePath(): string {
	return vscode.workspace.getConfiguration("pi").get<string>("executablePath", "");
}
