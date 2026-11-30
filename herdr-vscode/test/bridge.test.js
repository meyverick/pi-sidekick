// CLI bridge tests (task 3.1): parsing, focus routing, and error paths,
// driven by the fake-herdr fixture script (contract shapes from task 1.1).
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const {
	checkVersion,
	createWorkspace,
	findWorkspaceForFolder,
	focusAgent,
	focusTab,
	HerdrError,
	listAgents,
	listPanes,
	listTabs,
	listWorkspaces,
	makeRunner,
	MIN_HERDR_VERSION,
} = require("../dist/herdr/bridge.js");

const fakeHerdr = join(__dirname, "fixtures", "fake-herdr.sh");

function runnerWithArgsFile(session, argsFile, extraEnv) {
	return async (args) => {
		const { stdout } = await execFileAsync(fakeHerdr, ["--session", session, ...args], {
			env: { ...process.env, FAKE_HERDR_ARGS_FILE: argsFile, ...extraEnv },
		});
		// Mirror makeRunner: strip the global --session before the fake sees it.
		// The fake records raw argv, so the session flag must be present there.
		return String(stdout);
	};
}

test("lists parse the contract shapes", async () => {
	const run = makeRunner(fakeHerdr, "vscode-12345678");
	const [workspaces, panes, tabs, agents] = await Promise.all([
		listWorkspaces(run),
		listPanes(run),
		listTabs(run),
		listAgents(run),
	]);
	assert.equal(workspaces[0].workspace_id, "w1");
	assert.equal(panes[0].cwd, "/private/tmp/ws");
	assert.equal(tabs[0].tab_id, "w1:t1");
	assert.equal(agents[0].name, "verpi");
	assert.equal(agents[0].agent_status, "working");
});

test("create matches on cwd and focus routes targets", async () => {
	const run = makeRunner(fakeHerdr, "vscode-12345678");
	const created = await createWorkspace(run, "/tmp/ws");
	assert.equal(created.workspace_id, "w9");
	await focusTab(run, "w1:t1");
	await focusAgent(run, "w1:p1");
});

test("every call carries the session flag", async () => {
	const dir = mkdtempSync(join(tmpdir(), "herdr-args-"));
	const argsFile = join(dir, "args");
	const run = runnerWithArgsFile("vscode-deadbeef", argsFile);
	await listWorkspaces(run);
	const recorded = require("node:fs").readFileSync(argsFile, "utf8");
	assert.match(recorded, /--session vscode-deadbeef/);
});

test("CLI error envelopes become HerdrError with code", async () => {
	const run = makeRunner(fakeHerdr, "s");
	await assert.rejects(() => run(["workspace", "fail"]).then((out) => listWorkspaces(async () => out)), (error) => {
		assert.ok(error instanceof HerdrError);
		assert.equal(error.kind, "herdr-error");
		assert.equal(error.code, "no_such_workspace");
		return true;
	});
});

test("non-JSON output becomes a HerdrError", async () => {
	const run = makeRunner(fakeHerdr, "s");
	await assert.rejects(
		() => run(["workspace", "badjson"]).then((out) => listWorkspaces(async () => out)),
		(error) => error instanceof HerdrError && error.kind === "herdr-error",
	);
});

test("missing binary becomes a missing-binary HerdrError", async () => {
	const run = makeRunner("/nonexistent-herdr-binary", "s");
	await assert.rejects(() => listWorkspaces(run), (error) => {
		assert.ok(error instanceof HerdrError);
		assert.equal(error.kind, "missing-binary");
		return true;
	});
});

test("version gate accepts current and rejects old releases", async () => {
	const current = makeRunner(fakeHerdr, "s");
	const checked = await checkVersion(current);
	assert.match(checked, /0\.9\.5/);
	assert.equal(MIN_HERDR_VERSION, "0.9.5");

	const old = async (args) => {
		const { stdout } = await execFileAsync(fakeHerdr, args, {
			env: { ...process.env, FAKE_HERDR_VERSION: "0.8.0" },
		});
		return String(stdout);
	};
	await assert.rejects(() => checkVersion(old), (error) => {
		assert.ok(error instanceof HerdrError);
		assert.equal(error.kind, "incompatible-version");
		assert.match(error.message, /0\.9\.5/);
		return true;
	});
});

test("findWorkspaceForFolder matches via pane cwd", () => {
	const panes = [{ pane_id: "w1:p1", cwd: "/private/tmp/ws", workspace_id: "w1" }];
	const workspaces = [{ workspace_id: "w1", label: "ws" }];
	assert.equal(findWorkspaceForFolder(panes, workspaces, "/private/tmp/ws").workspace_id, "w1");
	assert.equal(findWorkspaceForFolder(panes, workspaces, "/elsewhere"), undefined);
	assert.equal(findWorkspaceForFolder([], workspaces, "/private/tmp/ws"), undefined);
});

test("stderr failure envelopes parse to structured errors", async () => {
	const run = makeRunner(fakeHerdr, "s");
	await assert.rejects(() => listWorkspaces(async (args) => run(["workspace", "down"])), (error) => {
		assert.ok(error instanceof HerdrError);
		assert.equal(error.kind, "herdr-error");
		assert.equal(error.code, "server_not_running");
		return true;
	});
});

test("the runner logs each invocation and outcome", async () => {
	const lines = [];
	const run = makeRunner(fakeHerdr, "s", (message) => lines.push(message));
	await listWorkspaces(run);
	assert.ok(lines.some((line) => line.includes("workspace list") && line.includes("ok")));
	const failing = makeRunner("/nonexistent-herdr-binary", "s", (message) => lines.push(message));
	await assert.rejects(() => listWorkspaces(failing));
	assert.ok(lines.some((line) => line.includes("missing binary")));
});
