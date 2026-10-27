import * as vscode from "vscode";
import { PiExecutableResolver } from "./pi/executable";
import { SessionsTreeProvider } from "./sessions-view";
import { ExtensionsTreeProvider, PiPackageItem, uninstallPackage, updatePackage } from "./extensions-view";
import { SessionTerminalManager, configuredExecutablePath } from "./terminal-manager";

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Resolves the folder a new session should run in, asking only when ambiguous. */
async function pickWorkspaceFolder(): Promise<string | undefined> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	if (folders.length === 0) {
		void vscode.window.showInformationMessage("Open a folder before starting a pi session.");
		return undefined;
	}
	if (folders.length === 1) return folders[0]?.uri.fsPath;
	const picked = await vscode.window.showQuickPick(
		folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, path: folder.uri.fsPath })),
		{ placeHolder: "Select the folder for the new pi session" },
	);
	return picked?.path;
}

export function activate(context: vscode.ExtensionContext): void {
	const resolver = new PiExecutableResolver();
	const terminals = new SessionTerminalManager(resolver);
	const sessions = new SessionsTreeProvider();
	const extensions = new ExtensionsTreeProvider();

	const sessionsView = vscode.window.createTreeView("pi.sessionsView", { treeDataProvider: sessions });
	const extensionsView = vscode.window.createTreeView("pi.extensionsView", { treeDataProvider: extensions });

	const packageDeps = { resolver, terminals, provider: extensions, configuredPath: configuredExecutablePath };

	context.subscriptions.push(
		terminals,
		sessionsView,
		extensionsView,

		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			sessions.refresh();
			extensions.refresh();
		}),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration("pi.executablePath")) resolver.invalidate();
		}),
		sessionsView.onDidChangeVisibility((event) => {
			if (event.visible) sessions.refresh();
		}),
		extensionsView.onDidChangeVisibility((event) => {
			if (event.visible) extensions.refresh();
		}),

		vscode.commands.registerCommand("pi.session.new", async () => {
			const cwd = await pickWorkspaceFolder();
			if (!cwd) return;
			try {
				await terminals.open({ cwd, label: "new session" });
				sessions.refresh();
			} catch (error) {
				void vscode.window.showErrorMessage(messageOf(error));
			}
		}),

		vscode.commands.registerCommand(
			"pi.session.open",
			async (argument: { filePath: string; label: string; cwd: string }) => {
				try {
					await terminals.open({ cwd: argument.cwd, label: argument.label, sessionFile: argument.filePath });
					sessions.refresh();
				} catch (error) {
					void vscode.window.showErrorMessage(messageOf(error));
				}
			},
		),

		vscode.commands.registerCommand("pi.extension.update", (item: PiPackageItem) => updatePackage(item, packageDeps)),
		vscode.commands.registerCommand("pi.extension.uninstall", (item: PiPackageItem) =>
			uninstallPackage(item, packageDeps),
		),
	);
}

export function deactivate(): void {}
