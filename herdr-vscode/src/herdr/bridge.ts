import { HerdrError, checkVersion, makeRunner, MIN_HERDR_VERSION, parseResponse } from "./runner";
import type { RunFn, LogFn } from "./runner";
import type { HerdrAgent, HerdrPane, HerdrTab, HerdrWorkspace } from "./types";

/** Lists the session's workspaces. Entries carry no cwd (use listPanes). */
export async function listWorkspaces(run: RunFn): Promise<HerdrWorkspace[]> {
	const result = parseResponse<{ type: string; workspaces: HerdrWorkspace[] }>(
		await run(["workspace", "list"]),
		"workspace list",
	);
	return result.workspaces;
}

/** Lists the session's panes. Pane entries carry the cwd used for matching. */
export async function listPanes(run: RunFn): Promise<HerdrPane[]> {
	const result = parseResponse<{ type: string; panes: HerdrPane[] }>(
		await run(["pane", "list"]),
		"pane list",
	);
	return result.panes;
}

/** Lists the session's tabs. */
export async function listTabs(run: RunFn): Promise<HerdrTab[]> {
	const result = parseResponse<{ type: string; tabs: HerdrTab[] }>(
		await run(["tab", "list"]),
		"tab list",
	);
	return result.tabs;
}

/** Lists the session's agents. */
export async function listAgents(run: RunFn): Promise<HerdrAgent[]> {
	const result = parseResponse<{ type: string; agents: HerdrAgent[] }>(
		await run(["agent", "list"]),
		"agent list",
	);
	return result.agents;
}

export interface CreatedWorkspace {
	workspace: HerdrWorkspace;
}

/** Creates a workspace rooted at cwd. Returns the created workspace. */
export async function createWorkspace(run: RunFn, cwd: string): Promise<HerdrWorkspace> {
	const result = parseResponse<{ type: string; workspace: HerdrWorkspace }>(
		await run(["workspace", "create", "--cwd", cwd]),
		"workspace create",
	);
	return result.workspace;
}

/** Focuses a tab by id. */
export async function focusTab(run: RunFn, tabId: string): Promise<void> {
	parseResponse<unknown>(await run(["tab", "focus", tabId]), "tab focus");
}

/** Focuses an agent by pane id or agent target. */
export async function focusAgent(run: RunFn, target: string): Promise<void> {
	parseResponse<unknown>(await run(["agent", "focus", target]), "agent focus");
}

/**
 * Finds the workspace whose panes live under folderPath, comparing against
 * canonicalized cwd values. Returns undefined when nothing matches.
 */
export function findWorkspaceForFolder(
	panes: HerdrPane[],
	workspaces: HerdrWorkspace[],
	folderPath: string,
): HerdrWorkspace | undefined {
	const workspaceIds = new Set(
		panes.filter((pane) => pane.cwd === folderPath).map((pane) => pane.workspace_id),
	);
	if (workspaceIds.size === 0) return undefined;
	return workspaces.find((workspace) => workspaceIds.has(workspace.workspace_id));
}

export { HerdrError, checkVersion, makeRunner, MIN_HERDR_VERSION };
export type { RunFn, LogFn };

/** True when the error means the session's server was never started. */
export function isServerNotRunning(error: unknown): boolean {
	return error instanceof HerdrError && error.code === "server_not_running";
}

export interface WaitForServerOptions {
	timeoutMs?: number;
	intervalMs?: number;
}

const SERVER_WAIT_TIMEOUT_MS = 10_000;
const SERVER_WAIT_INTERVAL_MS = 500;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Polls until the session server answers (attaching starts it). Throws the
 * last error on timeout, or any non-startup error immediately.
 */
export async function waitForServer(
	run: RunFn,
	options: WaitForServerOptions = {},
): Promise<void> {
	const timeoutMs = options.timeoutMs ?? SERVER_WAIT_TIMEOUT_MS;
	const intervalMs = options.intervalMs ?? SERVER_WAIT_INTERVAL_MS;
	const started = Date.now();
	let lastError: unknown = new HerdrError("herdr-error", "herdr server did not start.");
	while (Date.now() - started < timeoutMs) {
		try {
			await listWorkspaces(run);
			return;
		} catch (error) {
			if (!isServerNotRunning(error)) throw error;
			lastError = error;
			await sleep(intervalMs);
		}
	}
	throw lastError;
}
