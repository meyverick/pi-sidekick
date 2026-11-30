// Treeview tests (task 5.1): model building, status icons, empty and error
// rows, refresh signaling — against a fake vscode API.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function createFakeVscode(state) {
	state.fired ??= 0;
	return {
		TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
		ThemeIcon: class {
			constructor(id) {
				this.id = id;
			}
		},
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
			fire(value) {
				state.fired += 1;
				for (const listener of this.listeners) listener(value);
			}
			dispose() {}
		},
		workspace: { workspaceFolders: state.workspaceFolders },
		window: {
			createTreeView: () => ({ dispose: () => {} }),
			onDidChangeWindowState: () => ({ dispose: () => {} }),
		},
		commands: { registerCommand: () => ({ dispose: () => {} }) },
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

const workspaces = [{ workspace_id: "w1", label: "ws" }];
const tabs = [
	{ tab_id: "w1:t1", label: "1", workspace_id: "w1", focused: true, number: 1 },
	{ tab_id: "w1:t2", label: "2", workspace_id: "w1", focused: false, number: 2 },
];
const agents = [
	{
		name: "verpi",
		agent: "pi",
		agent_status: "working",
		pane_id: "w1:p1",
		tab_id: "w1:t1",
		workspace_id: "w1",
	},
	{
		name: "coder",
		agent: "codex",
		agent_status: "blocked",
		pane_id: "w1:p2",
		tab_id: "w1:t2",
		workspace_id: "w1",
	},
];

function loadTree(state, bridgeOverrides = {}, resolver = { resolve: async () => "/fake/herdr" }) {
	const fake = createFakeVscode(state);
	const { HerdrTreeProvider, buildTree } = requireWithFake("../dist/tree-view.js", fake);
	const provider = new HerdrTreeProvider(resolver, {
		sessionNameFor: () => "vscode-12345678",
		canonicalize: (p) => p,
		makeRunner: () => async () => {
			throw new Error("unexpected");
		},
		bridge: {
			checkVersion: async () => "herdr 0.9.5",
			listWorkspaces: async () => workspaces,
			listTabs: async () => tabs,
			listAgents: async () => agents,
			...bridgeOverrides,
		},
	});
	return { fake, provider, buildTree };
}

test("buildTree nests tabs under workspaces and agents under tabs", () => {
	const state = {};
	loadTree(state);
	const { buildTree } = require("../dist/tree-view.js");
	const roots = buildTree(workspaces, tabs, agents);
	assert.equal(roots.length, 1);
	assert.equal(roots[0].type, "workspace");
	assert.equal(roots[0].tabs.length, 2);
	assert.equal(roots[0].tabs[0].agents.length, 1);
	assert.equal(roots[0].tabs[0].agents[0].label, "verpi");
	assert.equal(roots[0].tabs[1].agents[0].label, "coder");
});

test("refresh builds the model and fires the change event", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { provider } = loadTree(state);
	await provider.refresh();
	const roots = provider.getChildren(undefined);
	assert.equal(roots.length, 1);
	assert.equal(state.fired, 1);
	const tabChildren = provider.getChildren(roots[0]);
	assert.equal(tabChildren.length, 2);
	const agentChildren = provider.getChildren(tabChildren[0]);
	assert.equal(agentChildren.length, 1);
	assert.equal(provider.getChildren(agentChildren[0]).length, 0);
	provider.dispose();
});

test("status icons map to agent states", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { provider } = loadTree(state, {
		listAgents: async () => [
			{ ...agents[0], agent_status: "working" },
			{ ...agents[0], name: "b", pane_id: "w1:p9", agent_status: "blocked" },
			{ ...agents[0], name: "c", pane_id: "w1:p8", agent_status: "done" },
			{ ...agents[0], name: "d", pane_id: "w1:p7", agent_status: "idle" },
			{ ...agents[0], name: "e", pane_id: "w1:p6", agent_status: "mystery" },
		],
	});
	await provider.refresh();
	const tab = provider.getChildren(provider.getChildren(undefined)[0])[0];
	const icons = provider.getChildren(tab).map((node) => provider.getTreeItem(node).iconPath.id);
	assert.deepEqual(icons, ["sync~spin", "bell", "check", "circle-outline", "question"]);
	provider.dispose();
});

test("empty session shows guidance, not an empty list", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { provider } = loadTree(state, {
		listWorkspaces: async () => [],
		listTabs: async () => [],
		listAgents: async () => [],
	});
	await provider.refresh();
	const roots = provider.getChildren(undefined);
	assert.equal(roots.length, 1);
	assert.equal(roots[0].type, "message");
	assert.ok(roots[0].label.includes("No Herdr workspaces"));
	provider.dispose();
});

test("no folder shows guidance", async () => {
	const state = { workspaceFolders: [] };
	const { provider } = loadTree(state);
	await provider.refresh();
	const roots = provider.getChildren(undefined);
	assert.equal(roots.length, 1);
	assert.ok(roots[0].label.includes("Open a folder"));
	provider.dispose();
});

test("bridge failures become error rows", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { provider } = loadTree(
		state,
		{
			listWorkspaces: async () => {
				throw new Error("herdr blew up");
			},
		},
		{ resolve: async () => "/fake/herdr" },
	);
	await provider.refresh();
	const roots = provider.getChildren(undefined);
	assert.equal(roots.length, 1);
	assert.equal(roots[0].type, "message");
	assert.ok(roots[0].label.includes("herdr blew up"));
	provider.dispose();
});

test("missing binary becomes an error row", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { provider } = loadTree(state, {}, {
		resolve: async () => {
			throw new Error("herdr was not found on PATH");
		},
	});
	await provider.refresh();
	const roots = provider.getChildren(undefined);
	assert.equal(roots.length, 1);
	assert.ok(roots[0].label.includes("not found on PATH"));
	provider.dispose();
});

test("agent and tab rows carry the focus command", async () => {
	const state = { workspaceFolders: [folder("/ws")] };
	const { provider } = loadTree(state);
	await provider.refresh();
	const tab = provider.getChildren(provider.getChildren(undefined)[0])[0];
	const tabItem = provider.getTreeItem(tab);
	assert.equal(tabItem.command.command, "herdr.tree.focus");
	assert.equal(tabItem.command.arguments[0], tab);
	const agent = provider.getChildren(tab)[0];
	const agentItem = provider.getTreeItem(agent);
	assert.equal(agentItem.command.command, "herdr.tree.focus");
	assert.equal(agentItem.command.arguments[0], agent);
	provider.dispose();
});

test("focusTreeNode reveals first, then focuses agents and tabs", async () => {
	const { focusTreeNode } = require("../dist/tree-view.js");
	const calls = [];
	const deps = {
		openOrReveal: async () => {
			calls.push("reveal");
			return true;
		},
		folderPaths: () => ["/ws"],
		resolveExecutable: async () => "/fake/herdr",
		makeRunner: (exe, session) => {
			calls.push(`run:${exe}:${session}`);
			return async () => "";
		},
		sessionNameFor: () => "vscode-12345678",
		canonicalize: (p) => p,
		focusAgent: async (run, target) => {
			calls.push(`agent:${target}`);
		},
		focusTab: async (run, tabId) => {
			calls.push(`tab:${tabId}`);
		},
		showError: async () => {},
	};
	const agentNode = {
		type: "agent",
		key: "agent:w1:t1:w1:p1",
		label: "verpi",
		description: "pi",
		agent: { pane_id: "w1:p1", tab_id: "w1:t1" },
	};
	assert.equal(await focusTreeNode(deps, agentNode), true);
	assert.deepEqual(calls, ["reveal", "run:/fake/herdr:vscode-12345678", "agent:w1:p1"]);

	calls.length = 0;
	const tabNode = { type: "tab", key: "tab:w1:t2", label: "2", tab: { tab_id: "w1:t2" }, agents: [] };
	assert.equal(await focusTreeNode(deps, tabNode), true);
	assert.deepEqual(calls, ["reveal", "run:/fake/herdr:vscode-12345678", "tab:w1:t2"]);
});

test("focusTreeNode ignores non-focusable rows and reveal failures", async () => {
	const { focusTreeNode } = require("../dist/tree-view.js");
	let focused = 0;
	const base = {
		folderPaths: () => ["/ws"],
		resolveExecutable: async () => "/fake/herdr",
		makeRunner: () => async () => "",
		sessionNameFor: () => "s",
		canonicalize: (p) => p,
		focusAgent: async () => {
			focused += 1;
		},
		focusTab: async () => {
			focused += 1;
		},
		showError: async () => {},
	};
	const message = { type: "message", key: "m", label: "hi", severity: "info" };
	assert.equal(await focusTreeNode({ ...base, openOrReveal: async () => true }, message), false);
	assert.equal(
		await focusTreeNode({ ...base, openOrReveal: async () => false }, { type: "tab", key: "t", label: "t", tab: { tab_id: "x" }, agents: [] }),
		false,
	);
	assert.equal(focused, 0);
});

test("focusTreeNode surfaces focus errors", async () => {
	const { focusTreeNode } = require("../dist/tree-view.js");
	const shown = [];
	const deps = {
		openOrReveal: async () => true,
		folderPaths: () => ["/ws"],
		resolveExecutable: async () => "/fake/herdr",
		makeRunner: () => async () => "",
		sessionNameFor: () => "s",
		canonicalize: (p) => p,
		focusAgent: async () => {
			throw new Error("agent gone");
		},
		focusTab: async () => {},
		showError: async (message) => {
			shown.push(message);
		},
	};
	const agentNode = { type: "agent", key: "a", label: "a", description: "d", agent: { pane_id: "w1:p1" } };
	assert.equal(await focusTreeNode(deps, agentNode), false);
	assert.ok(shown.some((m) => m.includes("agent gone")));
});

test("a session with no server yet shows guidance, not an error", async () => {
	const { HerdrError } = require("../dist/herdr/runner.js");
	const state = { workspaceFolders: [folder("/ws")] };
	const { provider } = loadTree(state, {
		listWorkspaces: async () => {
			throw new HerdrError("herdr-error", "no server", "server_not_running");
		},
	});
	await provider.refresh();
	const roots = provider.getChildren(undefined);
	assert.equal(roots.length, 1);
	assert.equal(roots[0].type, "message");
	assert.ok(roots[0].label.includes("No Herdr workspaces"));
	assert.equal(roots[0].command.command, "herdr.focusOrOpen");
	provider.dispose();
});
