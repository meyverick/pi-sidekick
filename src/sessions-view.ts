import * as vscode from "vscode";
import { getAgentDir, getGlobalSettingsPath, getWorkspaceSessionDir } from "./pi/paths";
import { listSessions, type SessionSummary } from "./pi/sessions";
import { readSettingsFile } from "./pi/settings";

const PLACEHOLDER_LABEL = "Untitled session";

function relativeTime(timestamp: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
	if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
	return `${Math.floor(seconds / 86400)}d ago`;
}

export function sessionLabel(summary: SessionSummary): string {
	return summary.name ?? summary.preview ?? PLACEHOLDER_LABEL;
}

interface SessionRow {
	summary: SessionSummary;
	folderName: string;
	cwd: string;
}

/**
 * The Sessions view: every pi session belonging to the open folder, newest
 * first. Reading is delegated to the session module, so this type only builds
 * tree items and keeps no state between refreshes.
 */
export class SessionsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.emitter.event;

	refresh(): void {
		this.emitter.fire();
	}

	getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
		return element;
	}

	async getChildren(): Promise<vscode.TreeItem[]> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		if (folders.length === 0) return [];

		const settings = await readSettingsFile(getGlobalSettingsPath(getAgentDir()));
		const rows: SessionRow[] = [];
		for (const folder of folders) {
			const cwd = folder.uri.fsPath;
			const sessionDir = getWorkspaceSessionDir({ cwd, settingsSessionDir: settings?.sessionDir });
			for (const summary of await listSessions(sessionDir)) {
				rows.push({ summary, folderName: folder.name, cwd });
			}
		}

		rows.sort((a, b) => b.summary.lastActivity - a.summary.lastActivity);
		const multipleFolders = folders.length > 1;
		return rows.map((row) => this.toItem(row, multipleFolders));
	}

	private toItem(row: SessionRow, multipleFolders: boolean): vscode.TreeItem {
		const label = sessionLabel(row.summary);
		const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
		const relative = relativeTime(row.summary.lastActivity);

		item.id = row.summary.filePath;
		item.description = multipleFolders ? `${row.folderName} · ${relative}` : relative;
		item.tooltip = [
			`ID: ${row.summary.id}`,
			`Folder: ${row.cwd}`,
			`File: ${row.summary.filePath}`,
			`Last activity: ${new Date(row.summary.lastActivity).toLocaleString()}`,
		].join("\n");
		item.iconPath = new vscode.ThemeIcon("history");
		item.command = {
			command: "pi.session.open",
			title: "Open Session",
			arguments: [{ filePath: row.summary.filePath, label, cwd: row.cwd }],
		};
		return item;
	}
}
