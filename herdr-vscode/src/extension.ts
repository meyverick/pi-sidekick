import * as vscode from "vscode";
import { join } from "node:path";
import { HerdrExecutableResolver } from "./herdr/executable";
import { makeRunner } from "./herdr/bridge";
import { HerdrTerminalManager, configuredExecutablePath } from "./terminal-manager";
import { HerdrTreeProvider, focusTreeNode, type HerdrTreeNode } from "./tree-view";
import { sessionNameForFolder, canonicalizeFolder } from "./session-name";

export function activate(context: vscode.ExtensionContext): void {
	const output = vscode.window.createOutputChannel("Herdr");
	const log = (message: string): void => {
		output.appendLine(message);
		// Visible in the Extension Development Host's Debug Console on F5.
		console.debug(`[herdr] ${message}`);
	};
	const resolver = new HerdrExecutableResolver(() => configuredExecutablePath());
	const herdrConfigPath = join(context.extensionUri.fsPath, "herdr-config", "config.toml");
	const terminals = new HerdrTerminalManager(resolver, { herdrConfigPath, log });
	const tree = new HerdrTreeProvider(resolver, { log });

	const treeView = vscode.window.createTreeView("herdr.treeView", { treeDataProvider: tree });
	tree.startPolling();

	context.subscriptions.push(
		terminals,
		treeView,
		tree,
		vscode.window.onDidChangeWindowState((state) => {
			if (state.focused) void tree.refresh();
		}),
		vscode.commands.registerCommand("herdr.focusOrOpen", () => terminals.openOrReveal()),
		vscode.commands.registerCommand("herdr.tree.refresh", () => tree.refresh()),
		vscode.commands.registerCommand("herdr.tree.focus", (node: HerdrTreeNode) =>
			focusTreeNode(
				{
					openOrReveal: () => terminals.openOrReveal(),
					folderPaths: () =>
						(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
					resolveExecutable: () => resolver.resolve(),
					makeRunner,
					log,
					sessionNameFor: sessionNameForFolder,
					canonicalize: canonicalizeFolder,
					showError: async (message: string) => {
						void (await vscode.window.showErrorMessage(message));
					},
				},
				node,
			),
		),
	);

	void tree.refresh();
}

export function deactivate(): void {
	// Managers own their disposables via context.subscriptions.
}
