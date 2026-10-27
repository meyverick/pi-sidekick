import * as vscode from "vscode";
import { sessionArgs } from "./pi/commands";
import type { PiExecutableResolver } from "./pi/executable";

export interface OpenSessionInput {
	cwd: string;
	label: string;
	/** Absolute path of the session file to resume; omit to start a new session. */
	sessionFile?: string;
}

/**
 * Opens pi sessions as terminals in the editor area, so they share the tab strip
 * with files, and keeps the set needed to broadcast `/reload`.
 */
export class SessionTerminalManager implements vscode.Disposable {
	private readonly terminals = new Set<vscode.Terminal>();
	private readonly closeListener: vscode.Disposable;

	constructor(private readonly resolver: PiExecutableResolver) {
		this.closeListener = vscode.window.onDidCloseTerminal((terminal) => {
			this.terminals.delete(terminal);
		});
	}

	async open(input: OpenSessionInput): Promise<void> {
		const executable = await this.resolver.resolve(configuredExecutablePath());
		const terminal = vscode.window.createTerminal({
			name: `Pi: ${input.label}`,
			shellPath: executable,
			shellArgs: sessionArgs(input.sessionFile),
			cwd: input.cwd,
			iconPath: new vscode.ThemeIcon("hubot"),
			location: vscode.TerminalLocation.Editor,
		});
		this.terminals.add(terminal);
		terminal.show(false);
	}

	/** Best effort: a terminal that already exited must not fail the caller. */
	reloadSessions(): void {
		for (const terminal of this.terminals) {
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
