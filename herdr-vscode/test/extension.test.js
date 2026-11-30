// Extension wiring tests (task 5.2): commands register and route through
// the manager and focus handler without spawning herdr when no folder exists.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function createFakeVscode(state) {
	state.messages ??= [];
	state.errors ??= [];
	state.commands ??= new Map();
	return {
		Disposable: class {
			dispose() {}
		},
		TerminalLocation: { Panel: 1, Editor: 2 },
		ThemeIcon: class {
			constructor(id) {
				this.id = id;
			}
		},
		TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
		EventEmitter: class {
			constructor() {
				this.listeners = [];
			}
			get event() {
				return (listener) => {
					this.listeners.push(listener);
					return { dispose: () => {} };
				};
			}
			fire() {}
			dispose() {}
		},
		workspace: {
			workspaceFolders: state.workspaceFolders,
			getConfiguration: () => ({ get: (key, fallback) => fallback }),
		},
		window: {
			terminals: [],
			outputLines: state.outputLines ??= [],
			createTerminal: (options) => {
				state.createdTerminal = options;
				return { creationOptions: options, exitStatus: undefined, show: () => {} };
			},
			onDidCloseTerminal: () => ({ dispose: () => {} }),
			createTreeView: () => ({ dispose: () => {} }),
			onDidChangeWindowState: () => ({ dispose: () => {} }),
			createOutputChannel: () => ({
				appendLine: (line) => state.outputLines.push(line),
				dispose: () => {},
			}),
			showInformationMessage: async (message) => {
				state.messages.push(message);
				return undefined;
			},
			showErrorMessage: async (message) => {
				state.errors.push(message);
				return undefined;
			},
		},
		commands: {
			registerCommand: (id, handler) => {
				state.commands.set(id, handler);
				return { dispose: () => {} };
			},
			executeCommand: async () => undefined,
		},
	};
}

function loadExtension(state) {
	const fake = createFakeVscode(state);
	const originalLoad = Module._load;
	Module._load = function (moduleRequest, parent, isMain) {
		if (moduleRequest === "vscode") return fake;
		return originalLoad.call(this, moduleRequest, parent, isMain);
	};
	try {
		for (const key of Object.keys(require.cache)) {
			if (key.includes("/dist/")) delete require.cache[key];
		}
		const extension = require("../dist/extension.js");
		extension.activate({ extensionUri: { fsPath: "/ext" }, subscriptions: [] });
		return state;
	} finally {
		Module._load = originalLoad;
	}
}

test("focusOrOpen with no folder reports instead of spawning", async () => {
	const state = loadExtension({ workspaceFolders: [] });
	assert.ok(state.commands.has("herdr.focusOrOpen"));
	assert.ok(state.commands.has("herdr.tree.refresh"));
	assert.ok(state.commands.has("herdr.tree.focus"));
	await state.commands.get("herdr.focusOrOpen")();
	assert.ok(state.messages.some((m) => m.includes("Open a folder")));
	assert.equal(state.createdTerminal, undefined);
});

test("tree focus with no folder does nothing", async () => {
	const state = loadExtension({ workspaceFolders: [] });
	const node = { type: "agent", key: "a", label: "a", description: "d", agent: { pane_id: "w1:p1" } };
	const result = await state.commands.get("herdr.tree.focus")(node);
	assert.equal(result, false);
	assert.equal(state.createdTerminal, undefined);
});
