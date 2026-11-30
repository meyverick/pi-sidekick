// Shapes of the herdr CLI JSON responses (pinned by contract task 1.1
// against herdr 0.9.5, socket protocol 22). Only the fields the extension
// reads are modeled; the CLI may return more.

/** `workspace list` entry. Note: no cwd — match folders via pane entries. */
export interface HerdrWorkspace {
	workspace_id: string;
	label: string;
	focused: boolean;
	tab_count: number;
	pane_count: number;
	agent_status: string;
	active_tab_id: string;
}

/** `pane list` entry. The cwd source for workspace matching. */
export interface HerdrPane {
	pane_id: string;
	cwd: string;
	foreground_cwd: string;
	workspace_id: string;
	tab_id: string;
	focused: boolean;
	agent_status: string;
}

/** `tab list` entry. */
export interface HerdrTab {
	tab_id: string;
	label: string;
	workspace_id: string;
	focused: boolean;
	pane_count: number;
	agent_status: string;
	number: number;
}

/** `agent list` entry. */
export interface HerdrAgent {
	name: string;
	agent: string;
	agent_status: string;
	pane_id: string;
	tab_id: string;
	workspace_id: string;
	cwd: string;
	foreground_cwd: string;
	focused: boolean;
	interactive_ready: boolean;
	terminal_title: string;
}

/** Agent states reported by herdr. */
export type HerdrAgentStatus = "working" | "blocked" | "done" | "idle" | "unknown";
