const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

/**
 * Minimal stand-in for the VS Code API. It covers exactly what activate() and
 * the tree providers touch, so wiring mistakes fail here instead of at runtime.
 */
function createFakeVscode(state) {
	class EventEmitter {
		constructor() {
			this.listeners = [];
			this.event = (listener) => {
				this.listeners.push(listener);
				return { dispose: () => {} };
			};
		}
		fire(value) {
			for (const listener of this.listeners) listener(value);
		}
		dispose() {}
	}

	class TreeItem {
		constructor(label, collapsibleState) {
			this.label = label;
			this.collapsibleState = collapsibleState;
		}
	}

	class ThemeIcon {
		constructor(id) {
			this.id = id;
		}
	}

	class Uri {
		constructor(fsPath) {
			this.fsPath = fsPath;
		}
		static file(fsPath) {
			return new Uri(fsPath);
		}
	}

	return {
		EventEmitter,
		TreeItem,
		ThemeIcon,
		Uri,
		TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
		TerminalLocation: { Panel: 1, Editor: 2 },
		ProgressLocation: { Notification: 15 },
		workspace: {
			workspaceFolders: state.workspaceFolders,
			getConfiguration: (section) => ({
				get: (key, fallback) => (section === "pi" && key === "executablePath" ? state.executablePath ?? fallback : fallback),
			}),
			onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
			onDidChangeConfiguration: () => ({ dispose: () => {} }),
		},
		window: {
			createTreeView: (id, options) => {
				state.views.push({ id, options });
				return {
					onDidChangeVisibility: () => ({ dispose: () => {} }),
					dispose: () => {},
				};
			},
			onDidCloseTerminal: () => ({ dispose: () => {} }),
			createTerminal: (options) => {
				state.terminals.push(options);
				return { show: () => {}, sendText: (text) => state.sentText.push(text) };
			},
			showInformationMessage: async (message) => {
				state.messages.push(message);
				return undefined;
			},
			showErrorMessage: async (message) => {
				state.errors.push(message);
				return undefined;
			},
			showWarningMessage: async (message) => {
				state.warnings.push(message);
				return undefined;
			},
			showQuickPick: async (items) => items[0],
			withProgress: async (_options, task) => task(),
		},
		commands: {
			registerCommand: (id, handler) => {
				state.commands.set(id, handler);
				return { dispose: () => {} };
			},
		},
	};
}

function loadExtensionWith(fake) {
	const originalLoad = Module._load;
	Module._load = function (request, parent, isMain) {
		if (request === "vscode") return fake;
		return originalLoad.call(this, request, parent, isMain);
	};
	try {
		for (const key of Object.keys(require.cache)) {
			if (key.includes("/dist/")) delete require.cache[key];
		}
		return require("../dist/extension.js");
	} finally {
		Module._load = originalLoad;
	}
}

function setup(t, { workspacePath }) {
	const root = mkdtempSync(join(tmpdir(), "pi-activation-"));
	const agent = join(root, "agent");
	const sessions = join(root, "sessions");
	mkdirSync(agent);
	mkdirSync(join(sessions, "ws"), { recursive: true });
	mkdirSync(join(workspacePath, ".pi"), { recursive: true });

	writeFileSync(
		join(sessions, "ws", "s.jsonl"),
		'{"type":"session","version":3,"id":"abc","timestamp":"2026-10-27T19:34:31.892Z","cwd":"/w"}\n' +
			JSON.stringify({ type: "message", message: { role: "user", content: "hello from the test" } }) +
			"\n" +
			JSON.stringify({ type: "session_info", name: "test-session" }) +
			"\n",
	);
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: ["npm:pi-mcp-adapter@1.2.3"] }));
	writeFileSync(join(workspacePath, ".pi", "settings.json"), JSON.stringify({ packages: ["npm:local-tool"] }));

	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	const previousSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	process.env.PI_CODING_AGENT_SESSION_DIR = join(sessions, "ws");

	t.after(() => {
		process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		process.env.PI_CODING_AGENT_SESSION_DIR = previousSessionDir;
		rmSync(root, { recursive: true, force: true });
	});

	return { root, agent, agentSettings: join(agent, "settings.json") };
}

test("activate registers the views and commands from the manifest", async (t) => {
	const workspacePath = mkdtempSync(join(tmpdir(), "pi-ws-"));
	setup(t, { workspacePath });

	const state = {
		workspaceFolders: [{ name: "ws", uri: { fsPath: workspacePath } }],
		views: [],
		commands: new Map(),
		terminals: [],
		sentText: [],
		messages: [],
		errors: [],
		warnings: [],
		executablePath: "",
	};
	const fake = createFakeVscode(state);
	const extension = loadExtensionWith(fake);

	const context = { subscriptions: [] };
	extension.activate(context);

	assert.deepEqual(
		state.views.map((view) => view.id),
		["pi.sessionsView", "pi.extensionsView"],
	);
	assert.deepEqual(
		[...state.commands.keys()].sort(),
		["pi.extension.uninstall", "pi.extension.update", "pi.session.new", "pi.session.open"],
	);
	assert.ok(context.subscriptions.length >= 6, "registrations must be disposable");

	const sessionsProvider = state.views[0].options.treeDataProvider;
	const items = await sessionsProvider.getChildren();
	assert.equal(items.length, 1);
	assert.equal(items[0].label, "test-session");
	assert.equal(items[0].command.command, "pi.session.open");
	assert.equal(items[0].command.arguments[0].filePath.endsWith("s.jsonl"), true);
	assert.equal(items[0].command.arguments[0].cwd, workspacePath);

	const extensionsProvider = state.views[1].options.treeDataProvider;
	const groups = await extensionsProvider.getChildren();
	assert.deepEqual(
		groups.map((group) => group.label),
		["Workspace", "Global"],
	);
	const workspacePackages = await extensionsProvider.getChildren(groups[0]);
	assert.equal(workspacePackages.length, 1);
	assert.equal(workspacePackages[0].label, "npm:local-tool");
	const globalPackages = await extensionsProvider.getChildren(groups[1]);
	assert.equal(globalPackages[0].label, "npm:pi-mcp-adapter@1.2.3");
	assert.equal(globalPackages[0].description, "1.2.3");
	assert.equal(globalPackages[0].contextValue, "piPackageItem");
});

test("opening a session launches the editor terminal on the exact file", async (t) => {
	const workspacePath = mkdtempSync(join(tmpdir(), "pi-ws-"));
	const { root } = setup(t, { workspacePath });

	const fakeBinary = join(root, "pi");
	writeFileSync(fakeBinary, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

	const state = {
		workspaceFolders: [{ name: "ws", uri: { fsPath: workspacePath } }],
		views: [],
		commands: new Map(),
		terminals: [],
		sentText: [],
		messages: [],
		errors: [],
		warnings: [],
		executablePath: fakeBinary,
	};
	const fake = createFakeVscode(state);
	const extension = loadExtensionWith(fake);
	extension.activate({ subscriptions: [] });

	await state.commands.get("pi.session.open")({
		filePath: "/tmp/session.jsonl",
		label: "labelled",
		cwd: workspacePath,
	});

	assert.equal(state.terminals.length, 1);
	assert.deepEqual(state.terminals[0].shellArgs, ["--session", "/tmp/session.jsonl"]);
	assert.equal(state.terminals[0].shellPath, fakeBinary);
	assert.equal(state.terminals[0].location, 2);
	assert.equal(state.terminals[0].name, "Pi: labelled");
	assert.equal(state.terminals[0].cwd, workspacePath);
	assert.deepEqual(state.errors, []);
});

test("a failing pi surfaces its stderr and claims no success", async (t) => {
	const workspacePath = mkdtempSync(join(tmpdir(), "pi-ws-"));
	const { root } = setup(t, { workspacePath });

	const failingBinary = join(root, "pi-failing");
	writeFileSync(failingBinary, "#!/bin/sh\nprintf 'boom: bad source\\n' >&2\nexit 3\n", { mode: 0o755 });

	const state = {
		workspaceFolders: [{ name: "ws", uri: { fsPath: workspacePath } }],
		views: [],
		commands: new Map(),
		terminals: [],
		sentText: [],
		messages: [],
		errors: [],
		warnings: [],
		executablePath: failingBinary,
	};
	const fake = createFakeVscode(state);
	const extension = loadExtensionWith(fake);
	extension.activate({ subscriptions: [] });

	const provider = state.views[1].options.treeDataProvider;
	const groups = await provider.getChildren();
	const items = await provider.getChildren(groups[0]);
	await state.commands.get("pi.extension.update")(items[0]);

	assert.deepEqual(state.messages, []);
	assert.equal(state.errors.length, 1);
	assert.equal(state.errors[0], "Update failed: boom: bad source");
	assert.deepEqual(state.sentText, []);
});

test("updating a package reports success and reloads open sessions", async (t) => {
	const workspacePath = mkdtempSync(join(tmpdir(), "pi-ws-"));
	const { root } = setup(t, { workspacePath });

	const fakeBinary = join(root, "pi");
	writeFileSync(fakeBinary, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

	const state = {
		workspaceFolders: [{ name: "ws", uri: { fsPath: workspacePath } }],
		views: [],
		commands: new Map(),
		terminals: [],
		sentText: [],
		messages: [],
		errors: [],
		warnings: [],
		executablePath: fakeBinary,
	};
	const fake = createFakeVscode(state);
	const extension = loadExtensionWith(fake);
	extension.activate({ subscriptions: [] });

	await state.commands.get("pi.session.open")({
		filePath: "/tmp/session.jsonl",
		label: "open",
		cwd: workspacePath,
	});

	const provider = state.views[1].options.treeDataProvider;
	const groups = await provider.getChildren();
	const items = await provider.getChildren(groups[0]);
	await state.commands.get("pi.extension.update")(items[0]);

	assert.deepEqual(state.messages, ["Updated npm:local-tool."]);
	assert.deepEqual(state.errors, []);
	assert.deepEqual(state.sentText, ["/reload"]);
});

test("uninstall asks before removing and does nothing when dismissed", async (t) => {
	const workspacePath = mkdtempSync(join(tmpdir(), "pi-ws-"));
	setup(t, { workspacePath });

	const state = {
		workspaceFolders: [{ name: "ws", uri: { fsPath: workspacePath } }],
		views: [],
		commands: new Map(),
		terminals: [],
		sentText: [],
		messages: [],
		errors: [],
		warnings: [],
		executablePath: "/fake/pi",
	};
	const fake = createFakeVscode(state);
	const extension = loadExtensionWith(fake);
	extension.activate({ subscriptions: [] });

	const provider = state.views[1].options.treeDataProvider;
	const groups = await provider.getChildren();
	const items = await provider.getChildren(groups[0]);

	// The fake resolves the modal with undefined, i.e. the user dismissed it.
	await state.commands.get("pi.extension.uninstall")(items[0]);
	assert.equal(state.warnings.length, 1);
	assert.match(state.warnings[0], /Uninstall pi package "npm:local-tool"/);
	assert.deepEqual(state.errors, []);
});
