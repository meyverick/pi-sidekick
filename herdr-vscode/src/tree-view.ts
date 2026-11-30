import * as vscode from "vscode";
import { sessionNameForFolder, canonicalizeFolder } from "./session-name";
import {
	checkVersion,
	focusAgent,
	focusTab,
	isServerNotRunning,
	listAgents,
	listTabs,
	listWorkspaces,
	makeRunner,
	type RunFn,
} from "./herdr/bridge";
import type { HerdrExecutableResolver } from "./herdr/executable";
import type { HerdrAgent, HerdrTab, HerdrWorkspace } from "./herdr/types";
import { HerdrError } from "./herdr/runner";
import type { LogFn } from "./herdr/runner";

export interface TreeViewDeps {
	sessionNameFor?: (folderPath: string) => string;
	canonicalize?: (folderPath: string) => string;
	makeRunner?: (executable: string, session: string, log?: LogFn) => RunFn;
	/** Receives one line per herdr invocation. */
	log?: LogFn;
	bridge?: {
		checkVersion: typeof checkVersion;
		listWorkspaces: typeof listWorkspaces;
		listTabs: typeof listTabs;
		listAgents: typeof listAgents;
	};
}

export type HerdrTreeNode =
	| { type: "workspace"; key: string; label: string; workspace: HerdrWorkspace; tabs: HerdrTreeNode[] }
	| { type: "tab"; key: string; label: string; tab: HerdrTab; agents: HerdrTreeNode[] }
	| { type: "agent"; key: string; label: string; description: string; agent: HerdrAgent }
	| { type: "message"; key: string; label: string; severity: "info" | "error"; command?: vscode.Command };

/** Pure model builder: nests tabs under workspaces and agents under tabs. Agents whose tab is missing are dropped. */
export function buildTree(
	workspaces: HerdrWorkspace[],
	tabs: HerdrTab[],
	agents: HerdrAgent[],
): HerdrTreeNode[] {
	const tabsByWorkspace = new Map<string, HerdrTab[]>();
	for (const tab of tabs) {
		const list = tabsByWorkspace.get(tab.workspace_id) ?? [];
		list.push(tab);
		tabsByWorkspace.set(tab.workspace_id, list);
	}
	const agentsByTab = new Map<string, HerdrAgent[]>();
	for (const agent of agents) {
		const list = agentsByTab.get(agent.tab_id) ?? [];
		list.push(agent);
		agentsByTab.set(agent.tab_id, list);
	}
	return workspaces.map((workspace) => ({
		type: "workspace",
		key: `ws:${workspace.workspace_id}`,
		label: workspace.label || workspace.workspace_id,
		workspace,
		tabs: (tabsByWorkspace.get(workspace.workspace_id) ?? [])
			.slice()
			.sort((a, b) => a.number - b.number)
			.map((tab) => ({
				type: "tab",
				key: `tab:${tab.tab_id}`,
				label: tab.label || `Tab ${tab.number}`,
				tab,
				agents: (agentsByTab.get(tab.tab_id) ?? []).map((agent) => ({
					type: "agent",
					key: `agent:${tab.tab_id}:${agent.pane_id}`,
					label: agent.name || agent.agent || agent.pane_id,
					description: `${agent.agent} · ${agent.pane_id}`,
					agent,
				})),
			})),
	}));
}

function statusIcon(status: string): vscode.ThemeIcon {
	switch (status) {
		case "working":
			return new vscode.ThemeIcon("sync~spin");
		case "blocked":
			return new vscode.ThemeIcon("bell");
		case "done":
			return new vscode.ThemeIcon("check");
		case "idle":
			return new vscode.ThemeIcon("circle-outline");
		default:
			return new vscode.ThemeIcon("question");
	}
}

const POLL_INTERVAL_MS = 4_000;

/**
 * VS Code tree provider for the session's workspaces, tabs, and agents.
 * Polls the herdr CLI scoped to the window's session; activating a row is
 * wired in task 5.2.
 */
export class HerdrTreeProvider implements vscode.TreeDataProvider<HerdrTreeNode>, vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<HerdrTreeNode | undefined>();
	readonly onDidChangeTreeData = this.emitter.event;
	private roots: HerdrTreeNode[] = [];
	private timer: ReturnType<typeof setInterval> | undefined;
	private lastCheckedExecutable: string | undefined;

	constructor(
		private readonly resolver: Pick<HerdrExecutableResolver, "resolve">,
		private readonly options: TreeViewDeps = {},
	) {}

	private sessionNameFor(folderPath: string): string {
		return (this.options.sessionNameFor ?? sessionNameForFolder)(folderPath);
	}

	private canonicalize(folderPath: string): string {
		return (this.options.canonicalize ?? canonicalizeFolder)(folderPath);
	}

	private bridge() {
		return (
			this.options.bridge ?? { checkVersion, listWorkspaces, listTabs, listAgents }
		);
	}

	getTreeItem(node: HerdrTreeNode): vscode.TreeItem {
		switch (node.type) {
			case "workspace":
				return {
					label: node.label,
					collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
					contextValue: "herdrWorkspace",
					iconPath: new vscode.ThemeIcon("multiple-windows"),
				} as vscode.TreeItem;
			case "tab":
				return {
					label: node.label,
					description: node.tab.focused ? "active" : undefined,
					collapsibleState:
						node.agents.length > 0
							? vscode.TreeItemCollapsibleState.Collapsed
							: vscode.TreeItemCollapsibleState.None,
					contextValue: "herdrTab",
					iconPath: new vscode.ThemeIcon("window"),
					command: { command: "herdr.tree.focus", title: "Focus in Herdr", arguments: [node] },
				} as vscode.TreeItem;
			case "agent":
				return {
					label: node.label,
					description: node.description,
					tooltip: `${node.agent.pane_id} in ${node.agent.workspace_id}`,
					collapsibleState: vscode.TreeItemCollapsibleState.None,
					contextValue: "herdrAgent",
					iconPath: statusIcon(node.agent.agent_status),
					command: { command: "herdr.tree.focus", title: "Focus in Herdr", arguments: [node] },
				} as vscode.TreeItem;
			case "message":
				return {
					label: node.label,
					tooltip: node.label,
					description: node.severity === "error" ? "error" : undefined,
					collapsibleState: vscode.TreeItemCollapsibleState.None,
					contextValue: "herdrMessage",
					iconPath: new vscode.ThemeIcon(node.severity === "error" ? "warning" : "info"),
					command: node.command,
				} as vscode.TreeItem;
		}
	}

	getChildren(node?: HerdrTreeNode): HerdrTreeNode[] {
		if (node === undefined) return this.roots;
		if (node.type === "workspace") return node.tabs;
		if (node.type === "tab") return node.agents;
		return [];
	}

	/** Rebuilds the model from the session. Never throws; errors become rows. */
	async refresh(): Promise<void> {
		this.roots = await this.load();
		this.emitter.fire(undefined);
	}

	private async load(): Promise<HerdrTreeNode[]> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		if (folders.length === 0) {
			return [
				{
					type: "message",
					key: "message:no-folder",
					label: "Open a folder to see its Herdr session.",
					severity: "info",
				},
			];
		}
		let executable: string;
		try {
			executable = await this.resolver.resolve();
		} catch (error) {
			return [this.errorNode(error)];
		}
		const session = this.sessionNameFor(this.canonicalize(folders[0].uri.fsPath));
		const run = (this.options.makeRunner ?? makeRunner)(executable, session, this.options.log);
		const bridge = this.bridge();
		try {
			if (executable !== this.lastCheckedExecutable) {
				await bridge.checkVersion(run);
				this.lastCheckedExecutable = executable;
			}
			const [workspaces, tabs, agents] = await Promise.all([
				bridge.listWorkspaces(run),
				bridge.listTabs(run),
				bridge.listAgents(run),
			]);
			if (workspaces.length === 0) {
				return [this.emptyState()];
			}
			return buildTree(workspaces, tabs, agents);
		} catch (error) {
			// A session that was never started has no server yet: show guidance
			// instead of a raw error. Opening Herdr starts it; polling refreshes.
			if (isServerNotRunning(error)) return [this.emptyState()];
			return [this.errorNode(error)];
		}
	}

	private emptyState(): HerdrTreeNode {
		return {
			type: "message",
			key: "message:empty",
			label: "No Herdr workspaces yet. Open Herdr to start one.",
			severity: "info",
			command: { command: "herdr.focusOrOpen", title: "Open Herdr" },
		};
	}

	private errorNode(error: unknown): HerdrTreeNode {
		const message = error instanceof HerdrError ? error.message : String(error);
		return { type: "message", key: "message:error", label: message, severity: "error" };
	}

	/** Starts polling refresh on an interval. Disposed with the provider. */
	startPolling(intervalMs: number = POLL_INTERVAL_MS): void {
		this.stopPolling();
		this.timer = setInterval(() => {
			void this.refresh();
		}, intervalMs);
		if (typeof this.timer === "object" && "unref" in this.timer) {
			(this.timer as { unref: () => void }).unref();
		}
	}

	stopPolling(): void {
		if (this.timer !== undefined) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	dispose(): void {
		this.stopPolling();
		this.emitter.dispose();
	}
}

export interface FocusDeps {
	/** Ensures the session workspace and terminal exist and are shown. */
	openOrReveal: () => Promise<boolean>;
	folderPaths: () => string[];
	resolveExecutable: () => Promise<string>;
	makeRunner?: (executable: string, session: string, log?: LogFn) => RunFn;
	sessionNameFor?: (folderPath: string) => string;
	canonicalize?: (folderPath: string) => string;
	focusAgent?: typeof focusAgent;
	focusTab?: typeof focusTab;
	showError?: (message: string) => Promise<void>;
	log?: LogFn;
}

/**
 * Focuses an agent or tab row in the terminal: reveals the terminal first,
 * then runs the matching herdr focus call scoped to the window's session.
 * Returns true when focus was requested. Never throws; errors are shown.
 */
export async function focusTreeNode(deps: FocusDeps, node: HerdrTreeNode): Promise<boolean> {
	if (node.type !== "agent" && node.type !== "tab") return false;
	const folders = deps.folderPaths();
	if (folders.length === 0) return false;
	const sessionNameFor = deps.sessionNameFor ?? sessionNameForFolder;
	const canonicalize = deps.canonicalize ?? canonicalizeFolder;
	const showError = deps.showError ?? (async () => undefined);
	if (!(await deps.openOrReveal())) return false;
	let executable: string;
	try {
		executable = await deps.resolveExecutable();
	} catch (error) {
		await showError(error instanceof HerdrError ? error.message : String(error));
		return false;
	}
	const run = (deps.makeRunner ?? makeRunner)(executable, sessionNameFor(canonicalize(folders[0])), deps.log);
	const doFocusAgent = deps.focusAgent ?? focusAgent;
	const doFocusTab = deps.focusTab ?? focusTab;
	try {
		if (node.type === "agent") await doFocusAgent(run, node.agent.pane_id);
		else await doFocusTab(run, node.tab.tab_id);
	} catch (error) {
		await showError(error instanceof HerdrError ? error.message : String(error));
		return false;
	}
	return true;
}
