// Terminal manager tests (task 4.1): open-or-reveal, adoption after reload,
// first-folder rule, and error paths — against a fake vscode API.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function createFakeVscode(state) {
	state.terminals ??= [];
	state.messages ??= [];
	state.errors ??= [];
	state.closeListeners ??= [];
	state.commands ??= new Map();

	return {
		Disposable: class {
			constructor(callable) {
				this.callable = callable;
			}
			dispose() {
				if (this.callable) this.callable();
			}
		},
		TerminalLocation: { Panel: 1, Editor: 2 },
		ThemeIcon: class {
			constructor(id) {
				this.id = id;
			}
		},
		workspace: {
			workspaceFolders: state.workspaceFolders,
			getConfiguration: () => ({ get: (key, fallback) => fallback }),
			onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
			onDidChangeConfiguration: () => ({ dispose: () => {} }),
		},
		window: {
			terminals: state.windowTerminals ?? [],
			createTerminal: (options) => {
				state.terminals.push(options);
				const terminal = {
					creationOptions: options,
					exitStatus: undefined,
					shown: 0,
					show: () => {
						terminal.shown += 1;
					},
				};
				state.terminalObjects ??= [];
				state.terminalObjects.push(terminal);
				return terminal;
			},
			onDidCloseTerminal: (handler) => {
				state.closeListeners.push(handler);
				return { dispose: () => {} };
			},
			createTreeView: () => ({ dispose: () => {} }),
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

function requireWithFake(request, fake) {
	const originalLoad = Module._load;
	Module._load = function (moduleRequest, parent, isMain) {
		if (moduleRequest === "vscode") return fake;
		return originalLoad.call(this, moduleRequest, parent, isMain);
	};
	try {
		delete require.cache[require.resolve(request)];
		return require(request);
	} finally {
		Module._load = originalLoad;
	}
}

function folder(path) {
	return { uri: { fsPath: path }, name: path, index: 0 };
}

/** Bridge fakes: canned lists with fixture-shaped entries. */
function fakeBridge(overrides = {}) {
	return {
		checkVersion: async () => "herdr 0.9.5",
		listWorkspaces: async () => [{ workspace_id: "w1", label: "ws" }],
		listPanes: async () => [
			{ pane_id: "w1:p1", cwd: "/ws", workspace_id: "w1", focused: true },
		],
		createWorkspace: async (_run, _cwd) => ({ workspace_id: "w9", label: "new" }),
		...overrides,
	};
}

function loadManager(state, managerOverrides = {}, resolverExecutable = "/fake/herdr") {
	const fake = createFakeVscode(state);
	const { HerdrTerminalManager } = requireWithFake("../dist/terminal-manager.js", fake);
	const calls = { created: 0, makeRunner: [], bridge: fakeBridge(managerOverrides.bridge) };
	const manager = new HerdrTerminalManager(
		{ resolve: async () => resolverExecutable },
		{
			herdrConfigPath: "/ext/herdr-config/config.toml",
			sessionNameFor: () => "vscode-12345678",
			canonicalize: (p) => p,
			makeRunner: (exe, session) => {
				calls.makeRunner.push({ exe, session });
				return async () => {
					throw new Error("unexpected bridge call in this test");
				};
			},
			bridge: calls.bridge,
		},
	);
	return { fake, manager, calls, state };
}

test("no folder open reports a message and launches nothing", async () => {
	const state = { workspaceFolders: [] };
	const { manager } = loadManager(state);
	assert.equal(await manager.openOrReveal(), false);
	assert.equal(state.terminals.length, 0);
	assert.ok(state.messages.some((m) => m.includes("Open a folder")));
	manager.dispose();
});

test("first launch creates an editor terminal with session env", async () => {
	const state = { workspaceFolders: [folder("/ws"), folder("/other")] };
	const created = [];
	const { manager } = loadManager(state, {
		bridge: fakeBridge({
			listPanes: async () => [],
			createWorkspace: async (run, cwd) => {
				created.push(cwd);
				return { workspace_id: "w9", label: "new" };
			},
		}),
	});
	assert.equal(await manager.openOrReveal(), true);
	assert.deepEqual(created, ["/ws"]);
	assert.equal(state.terminals.length, 1);
	const options = state.terminals[0];
	assert.equal(options.shellPath, "/fake/herdr");
	assert.deepEqual(options.shellArgs, ["--session", "vscode-12345678"]);
	assert.equal(options.cwd, "/ws");
	assert.equal(options.location, 2); // TerminalLocation.Editor
	assert.equal(options.env.HERDR_CONFIG_PATH, "/ext/herdr-config/config.toml");
	assert.match(options.env.HERDR_VSCODE_TERMINAL_ID, /^[0-9a-f-]{36}$/);
	manager.dispose();
});

test("a live terminal is revealed instead of duplicated", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { manager } = loadManager(state);
	assert.equal(await manager.openOrReveal(), true);
	assert.equal(await manager.openOrReveal(), true);
	assert.equal(state.terminals.length, 1);
	assert.equal(state.terminalObjects[0].shown, 2);
	manager.dispose();
});

test("terminals are adopted after a reload via the env marker", async () => {
	const state = {
		workspaceFolders: [folder("/ws")],
		windowTerminals: [
			{
				exitStatus: undefined,
				shown: 0,
				show() {
					this.shown += 1;
				},
				creationOptions: {
					shellPath: "/fake/herdr",
					shellArgs: ["--session", "vscode-12345678"],
					env: { HERDR_VSCODE_TERMINAL_ID: "abc" },
				},
			},
		],
	};
	const { manager } = loadManager(state);
	assert.equal(await manager.openOrReveal(), true);
	assert.equal(state.terminals.length, 0);
	assert.equal(state.windowTerminals[0].shown, 1);
	manager.dispose();
});

test("a closed terminal is forgotten and relaunched", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { manager } = loadManager(state);
	assert.equal(await manager.openOrReveal(), true);
	const [terminal] = state.terminalObjects;
	for (const listener of state.closeListeners) listener(terminal);
	assert.equal(await manager.openOrReveal(), true);
	assert.equal(state.terminals.length, 2);
	manager.dispose();
});

test("an incompatible herdr reports an error and launches nothing", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { manager } = loadManager(state, {
		bridge: fakeBridge({
			checkVersion: async () => {
				throw new Error("herdr 0.1.0 is too old");
			},
		}),
	});
	assert.equal(await manager.openOrReveal(), false);
	assert.equal(state.terminals.length, 0);
	assert.ok(state.errors.some((m) => m.includes("too old")));
	manager.dispose();
});

test("first launch starts the server, then ensures the workspace", async () => {
	const { HerdrError } = require("../dist/herdr/runner.js");
	const srvDown = () => new HerdrError("herdr-error", "no server", "server_not_running");
	let up = false;
	const state = { workspaceFolders: [folder("/ws")] };
	const created = [];
	const fake = createFakeVscode(state);
	const { HerdrTerminalManager } = requireWithFake("../dist/terminal-manager.js", fake);
	const manager = new HerdrTerminalManager(
		{ resolve: async () => "/fake/herdr" },
		{
			herdrConfigPath: "/ext/herdr-config/config.toml",
			sessionNameFor: () => "vscode-12345678",
			canonicalize: (p) => p,
			serverTimeoutMs: 2000,
			serverPollMs: 5,
			makeRunner: () => async () => {
				up = true;
				return JSON.stringify({ id: "x", result: { type: "workspace_list", workspaces: [] } });
			},
			bridge: fakeBridge({
				listPanes: async () => {
					if (!up) throw srvDown();
					return [];
				},
				listWorkspaces: async () => {
					if (!up) throw srvDown();
					return [{ workspace_id: "w1", label: "ws" }];
				},
				createWorkspace: async (run, cwd) => {
					created.push(cwd);
					return { workspace_id: "w9", label: "new" };
				},
			}),
		},
	);
	assert.equal(await manager.openOrReveal(), true);
	assert.equal(state.terminals.length, 1);
	assert.deepEqual(created, ["/ws"]);
	manager.dispose();
});

test("a server that never starts reports an error", async () => {
	const { HerdrError } = require("../dist/herdr/runner.js");
	const state = { workspaceFolders: [folder("/ws")] };
	const fake = createFakeVscode(state);
	const { HerdrTerminalManager } = requireWithFake("../dist/terminal-manager.js", fake);
	const manager = new HerdrTerminalManager(
		{ resolve: async () => "/fake/herdr" },
		{
			herdrConfigPath: "/ext/herdr-config/config.toml",
			sessionNameFor: () => "vscode-12345678",
			canonicalize: (p) => p,
			serverTimeoutMs: 60,
			serverPollMs: 5,
			makeRunner: () => async () => {
				throw new HerdrError("herdr-error", "no server", "server_not_running");
			},
			bridge: fakeBridge({
				checkVersion: async () => "herdr 0.9.5",
				listPanes: async () => {
					throw new HerdrError("herdr-error", "no server", "server_not_running");
				},
				listWorkspaces: async () => {
					throw new HerdrError("herdr-error", "no server", "server_not_running");
				},
			}),
		},
	);
	assert.equal(await manager.openOrReveal(), false);
	assert.ok(state.errors.length > 0);
	manager.dispose();
});
