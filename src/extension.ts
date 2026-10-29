import * as vscode from "vscode";
import { join } from "node:path";
import { messageOf } from "./errors";
import { PiExecutableResolver } from "./pi/executable";
import { mementoValidators } from "./pi/updates";
import { ConfigTreeProvider } from "./config-view";
import { SessionsTreeProvider, SessionItem, deleteSession, renameSession } from "./sessions-view";
import {
	ExtensionsTreeProvider,
	PiPackageItem,
	ScopeGroupItem,
	installPackage,
	uninstallPackage,
	updatePackage,
} from "./extensions-view";
import { SessionTerminalManager, configuredExecutablePath } from "./terminal-manager";
import { UpdateService, updatePi, type UpdateStatus } from "./update-service";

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

export interface ActivationOptions {
	/** Injected in tests; the real service talks to the registry. */
	updates?: UpdateStatus;
}

export function activate(context: vscode.ExtensionContext, options?: ActivationOptions): void {
	const resolver = new PiExecutableResolver();
	const identityDir = join(context.globalStorageUri.fsPath, "terminal-identity");
	const bridgePath = join(context.extensionUri.fsPath, "bridge", "pi-session-bridge.js");
	const terminals = new SessionTerminalManager(resolver, identityDir, bridgePath);
	const sessions = new SessionsTreeProvider();
	const updates =
		options?.updates ??
		new UpdateService({
			resolver,
			configuredPath: configuredExecutablePath,
			workspaceRoot: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
			validators: mementoValidators(context.globalState),
		});
	const extensions = new ExtensionsTreeProvider(updates);
	const config = new ConfigTreeProvider();

	const sessionsView = vscode.window.createTreeView("pi.sessionsView", { treeDataProvider: sessions });
	const extensionsView = vscode.window.createTreeView("pi.extensionsView", { treeDataProvider: extensions });
	const configView = vscode.window.createTreeView("pi.configView", { treeDataProvider: config });

	const packageDeps = {
		resolver,
		terminals,
		provider: extensions,
		updates,
		configuredPath: configuredExecutablePath,
		workspaceRoot: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
	};
	const renameDeps = { terminals, provider: sessions };

	let updatesStarted = false;
	const startUpdates = (): void => {
		if (updatesStarted) return;
		updatesStarted = true;
		updates.ensureChecked();
	};

	void vscode.commands.executeCommand("setContext", "pi.piUpdateAvailable", updates.pi !== undefined);

	context.subscriptions.push(
		terminals,
		sessions,
		extensions,
		config,
		updates,
		sessionsView,
		extensionsView,
		configView,

		updates.onDidChange(() => {
			extensions.refresh();
			void vscode.commands.executeCommand("setContext", "pi.piUpdateAvailable", updates.pi !== undefined);
		}),

		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			sessions.refresh();
			extensions.refresh();
		}),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration("pi.executablePath")) resolver.invalidate();
		}),
		sessionsView.onDidChangeVisibility((event) => {
			if (!event.visible) return;
			sessions.refresh();
			startUpdates();
		}),
		extensionsView.onDidChangeVisibility((event) => {
			if (!event.visible) return;
			extensions.refresh();
			startUpdates();
		}),
		configView.onDidChangeVisibility((event) => {
			if (event.visible) config.refresh();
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

		vscode.commands.registerCommand("pi.session.rename", (item: SessionItem | undefined) =>
			item instanceof SessionItem ? renameSession(item, renameDeps) : undefined,
		),
		vscode.commands.registerCommand("pi.session.delete", (item: SessionItem | undefined) =>
			item instanceof SessionItem ? deleteSession(item, renameDeps) : undefined,
		),

		vscode.commands.registerCommand("pi.extension.install", (item: ScopeGroupItem) =>
			item instanceof ScopeGroupItem ? installPackage(item, packageDeps) : undefined,
		),
		vscode.commands.registerCommand("pi.extension.update", (item: PiPackageItem | undefined) =>
			item instanceof PiPackageItem ? updatePackage(item, packageDeps) : undefined,
		),
		vscode.commands.registerCommand("pi.extension.uninstall", (item: PiPackageItem | undefined) =>
			item instanceof PiPackageItem ? uninstallPackage(item, packageDeps) : undefined,
		),
		vscode.commands.registerCommand("pi.self.update", () =>
			updatePi({ resolver, configuredPath: configuredExecutablePath, updates, terminals }),
		),
		vscode.commands.registerCommand("pi.updates.refresh", () => updates.invalidate()),
		vscode.commands.registerCommand("pi.config.refresh", () => config.refresh()),
	);
}

export function deactivate(): void {}
