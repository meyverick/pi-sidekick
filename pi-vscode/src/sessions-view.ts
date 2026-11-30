import * as vscode from "vscode";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { messageOf } from "./errors";
import { getAgentDir, getGlobalSettingsPath, getWorkspaceSessionDir } from "./pi/paths";
import {
	appendSessionName,
	listSessions,
	sessionLabel,
	type SessionSummary,
	type SessionSummaryCache,
	type SessionSummaryReader,
} from "./pi/sessions";
import { readSettingsFile } from "./pi/settings";
import type { SessionTerminalManager } from "./terminal-manager";

/** A turn streams many writes; collapse them into one rebuild. */
const WATCH_DEBOUNCE_MS = 750;

function relativeTime(timestamp: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
	if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
	return `${Math.floor(seconds / 86400)}d ago`;
}

export class SessionItem extends vscode.TreeItem {
	constructor(
		readonly summary: SessionSummary,
		readonly cwd: string,
		folderName: string,
		multipleFolders: boolean,
	) {
		super(sessionLabel(summary), vscode.TreeItemCollapsibleState.None);

		const relative = relativeTime(summary.lastActivity);
		this.id = summary.filePath;
		this.contextValue = "piSessionItem";
		this.description = multipleFolders ? `${folderName} · ${relative}` : relative;

		const tooltip = [
			`ID: ${summary.id}`,
			`Folder: ${cwd}`,
			`File: ${summary.filePath}`,
			`Last activity: ${new Date(summary.lastActivity).toLocaleString()}`,
		];
		if (summary.preview) tooltip.unshift(`First message: ${summary.preview}`);
		this.tooltip = tooltip.join("\n");

		this.iconPath = new vscode.ThemeIcon("history");
		this.command = {
			command: "pi.session.open",
			title: "Open Session",
			arguments: [{ filePath: summary.filePath, label: sessionLabel(summary), cwd }],
		};
	}
}

interface SessionRow {
	summary: SessionSummary;
	cwd: string;
	folderName: string;
}

export interface SessionsProviderOptions {
	/** Reused across refreshes so unchanged session files are never read again. */
	cache?: SessionSummaryCache;
	/** Injected in tests so reads can be counted or delayed. */
	readSummary?: SessionSummaryReader;
}

/**
 * The Sessions view: every pi session belonging to the open folder, newest
 * first. It watches the session folders so a name changed from inside pi shows
 * up without a manual refresh.
 */
export class SessionsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.emitter.event;

	private readonly cache: SessionSummaryCache;
	private readonly readSummary: SessionSummaryReader | undefined;
	private watchers: vscode.FileSystemWatcher[] = [];
	private watchedKey = "";
	private timer: NodeJS.Timeout | undefined;
	private listing: Promise<vscode.TreeItem[]> | undefined;
	private followUp: Promise<vscode.TreeItem[]> | undefined;

	constructor(options: SessionsProviderOptions = {}) {
		this.cache = options.cache ?? new Map();
		this.readSummary = options.readSummary;
	}

	refresh(): void {
		this.emitter.fire();
	}

	getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
		return element;
	}

	/**
	 * Never runs two listings at once. A request that arrives mid-listing gets
	 * one further listing after it, so writes made before the request are
	 * reflected instead of dropped.
	 */
	getChildren(): Promise<vscode.TreeItem[]> {
		if (!this.listing) return this.startListing();
		if (!this.followUp) {
			this.followUp = this.listing
				.catch(() => [])
				.then(() => {
					this.followUp = undefined;
					return this.startListing();
				});
		}
		return this.followUp;
	}

	private startListing(): Promise<vscode.TreeItem[]> {
		const listing = this.buildRows().finally(() => {
			if (this.listing === listing) this.listing = undefined;
		});
		this.listing = listing;
		return listing;
	}

	private async buildRows(): Promise<vscode.TreeItem[]> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		if (folders.length === 0) {
			this.ensureWatchers([]);
			return [];
		}

		const settings = await readSettingsFile(getGlobalSettingsPath(getAgentDir()));

		// Several folders can resolve to one directory through a sessionDir override,
		// so the directory is the unit of work, not the folder.
		const targets = new Map<string, { cwd: string; folderName: string }>();
		for (const folder of folders) {
			const cwd = folder.uri.fsPath;
			const sessionDir = getWorkspaceSessionDir({ cwd, settingsSessionDir: settings?.sessionDir });
			if (!targets.has(sessionDir)) targets.set(sessionDir, { cwd, folderName: folder.name });
		}

		this.pruneCache([...targets.keys()]);

		const rows: SessionRow[] = [];
		await Promise.all(
			[...targets].map(async ([sessionDir, owner]) => {
				const sessions = await listSessions(sessionDir, { cache: this.cache, readSummary: this.readSummary });
				for (const summary of sessions) {
					rows.push({ summary, cwd: owner.cwd, folderName: owner.folderName });
				}
			}),
		);

		this.ensureWatchers([...targets.keys()]);
		rows.sort((a, b) => b.summary.lastActivity - a.summary.lastActivity);
		const multipleFolders = folders.length > 1;
		return rows.map((row) => new SessionItem(row.summary, row.cwd, row.folderName, multipleFolders));
	}

	/** Drops summaries whose directory no longer belongs to the workspace. */
	private pruneCache(seenDirs: readonly string[]): void {
		const keep = new Set(seenDirs);
		for (const key of [...this.cache.keys()]) {
			if (!keep.has(dirname(key))) this.cache.delete(key);
		}
	}

	dispose(): void {
		this.clearTimer();
		this.disposeWatchers();
		this.cache.clear();
		this.listing = undefined;
		this.followUp = undefined;
		this.emitter.dispose();
	}

	private ensureWatchers(dirs: string[]): void {
		// A watcher created before its folder exists never fires, so the folder's
		// presence is part of the identity that decides whether to rebuild.
		const infos = dirs.map((dir) => ({ dir, exists: existsSync(dir) }));
		const key = infos.map((info) => `${info.dir}:${info.exists}`).join("|");
		if (key === this.watchedKey) return;

		this.disposeWatchers();
		this.watchedKey = key;

		for (const info of infos) {
			if (!info.exists) continue;
			const watcher = vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(vscode.Uri.file(info.dir), "*.jsonl"),
			);
			const schedule = (): void => this.scheduleRefresh();
			watcher.onDidChange(schedule);
			watcher.onDidCreate(schedule);
			watcher.onDidDelete(schedule);
			this.watchers.push(watcher);
		}
	}

	private disposeWatchers(): void {
		for (const watcher of this.watchers) watcher.dispose();
		this.watchers = [];
	}

	private scheduleRefresh(): void {
		this.clearTimer();
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.refresh();
		}, WATCH_DEBOUNCE_MS);
	}

	private clearTimer(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
	}
}

export interface RenameDeps {
	terminals: SessionTerminalManager;
	provider: SessionsTreeProvider;
}

export async function deleteSession(item: SessionItem, deps: RenameDeps): Promise<void> {
	const filePath = item.summary.filePath;
	const label = sessionLabel(item.summary);

	// Checked before the dialog: a refused delete should not ask for permission.
	if (deps.terminals.isSessionOpen(filePath)) {
		void vscode.window.showInformationMessage(
			`Close the terminal tab running "${label}" before deleting it.`,
		);
		return;
	}

	const confirmation = await vscode.window.showWarningMessage(
		`Delete session "${label}"?`,
		{
			modal: true,
			detail: `${filePath}\n\nThe file is moved to the system trash where the platform provides one.`,
		},
		"Delete",
	);
	if (confirmation !== "Delete") return;

	try {
		await vscode.workspace.fs.delete(vscode.Uri.file(filePath), { useTrash: true });
		deps.provider.refresh();
		void vscode.window.showInformationMessage(`Deleted "${label}".`);
	} catch (error) {
		void vscode.window.showErrorMessage(`Delete failed: ${messageOf(error)}`);
	}
}

export async function renameSession(item: SessionItem, deps: RenameDeps): Promise<void> {
	if (deps.terminals.isSessionOpen(item.summary.filePath)) {
		void vscode.window.showInformationMessage(
			"This session is open in a terminal. Rename it there with /name so the running session stays in sync.",
		);
		return;
	}

	const name = await vscode.window.showInputBox({
		prompt: "Session name",
		value: item.summary.name ?? "",
		placeHolder: "e.g. refactor-auth",
		validateInput: (value) => (value.trim().length > 0 ? undefined : "Enter a name"),
	});
	if (name === undefined) return;

	try {
		await appendSessionName(item.summary.filePath, name);
		deps.provider.refresh();
		void vscode.window.showInformationMessage(`Renamed session to "${name.trim()}".`);
	} catch (error) {
		void vscode.window.showErrorMessage(`Rename failed: ${messageOf(error)}`);
	}
}
