import { open, readdir, stat } from "node:fs/promises";
import { appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

/**
 * Reads pi session files without loading them. A transcript can be tens of
 * megabytes; the sidebar only needs the header line, the latest recorded name,
 * and a preview of the first user message, so reads stay inside two fixed-size
 * windows.
 */

const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 64 * 1024;
const PREVIEW_LENGTH = 120;
const READ_CONCURRENCY = 16;

export interface SessionSummary {
	filePath: string;
	id: string;
	name?: string;
	preview?: string;
	lastActivity: number;
	/** Identifier of the file's last entry, used to chain appended entries. */
	lastEntryId?: string;
}

type JsonRecord = Record<string, unknown>;

/** One cached summary, valid while the file keeps this size and modification time. */
export interface CachedSessionSummary {
	size: number;
	mtimeMs: number;
	summary: SessionSummary;
}

export type SessionSummaryCache = Map<string, CachedSessionSummary>;
export type SessionSummaryReader = (filePath: string, lastActivity: number) => Promise<SessionSummary | null>;

export interface ListSessionsOptions {
	cache?: SessionSummaryCache;
	/** Injected in tests so reads can be counted. */
	readSummary?: SessionSummaryReader;
}

function asRecord(value: unknown): JsonRecord | undefined {
	return typeof value === "object" && value !== null ? (value as JsonRecord) : undefined;
}

function textOf(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;

	const parts: string[] = [];
	for (const part of content) {
		if (typeof part === "string") {
			parts.push(part);
			continue;
		}
		const record = asRecord(part);
		if (record && record.type === "text" && typeof record.text === "string") {
			parts.push(record.text);
		}
	}
	return parts.length > 0 ? parts.join(" ") : undefined;
}

function userMessageText(message: unknown): string | undefined {
	const record = asRecord(message);
	if (!record || record.role !== "user") return undefined;
	return textOf(record.content);
}

function toPreview(text: string): string | undefined {
	const collapsed = text.replace(/\s+/g, " ").trim();
	if (!collapsed) return undefined;
	return collapsed.length > PREVIEW_LENGTH ? `${collapsed.slice(0, PREVIEW_LENGTH - 1)}…` : collapsed;
}

/**
 * Reads from `position` until the buffer is full or the file ends. Short reads
 * happen on growing files and on some filesystems.
 */
async function readFully(
	handle: Awaited<ReturnType<typeof open>>,
	buffer: Buffer,
	position: number,
): Promise<Buffer> {
	let filled = 0;
	while (filled < buffer.length) {
		const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, position + filled);
		if (bytesRead === 0) break;
		filled += bytesRead;
	}
	return buffer.subarray(0, filled);
}

/**
 * A window starting mid-line begins with a fragment. Drop it only when the byte
 * before the window is not a newline, so a window that starts on a boundary
 * keeps its first complete line.
 */
function alignTail(raw: Buffer): Buffer {
	if (raw.length === 0) return raw;
	if (raw[0] === 0x0a) return raw.subarray(1);
	const newline = raw.indexOf(0x0a, 1);
	return newline === -1 ? Buffer.alloc(0) : raw.subarray(newline + 1);
}

interface WindowText {
	head: string;
	tail: string;
	endsWithNewline: boolean;
}

async function readWindows(filePath: string): Promise<WindowText | undefined> {
	const handle = await open(filePath, "r");
	try {
		const { size } = await handle.stat();
		if (size <= HEAD_BYTES + TAIL_BYTES) {
			const buffer = size === 0 ? Buffer.alloc(0) : await readFully(handle, Buffer.allocUnsafe(size), 0);
			return {
				head: buffer.toString("utf8"),
				tail: "",
				endsWithNewline: buffer.length === 0 || buffer[buffer.length - 1] === 0x0a,
			};
		}

		const head = await readFully(handle, Buffer.allocUnsafe(HEAD_BYTES), 0);
		const tailStart = size - TAIL_BYTES;
		const rawTail = await readFully(handle, Buffer.allocUnsafe(TAIL_BYTES + 1), tailStart - 1);
		return {
			head: head.toString("utf8"),
			tail: alignTail(rawTail).toString("utf8"),
			endsWithNewline: rawTail[rawTail.length - 1] === 0x0a,
		};
	} finally {
		await handle.close();
	}
}

function* entriesOf(windows: WindowText): Generator<JsonRecord> {
	for (const text of [windows.head, windows.tail]) {
		for (const line of text.split("\n")) {
			if (!line.trim()) continue;
			let entry: JsonRecord | undefined;
			try {
				entry = asRecord(JSON.parse(line));
			} catch {
				continue;
			}
			if (entry) yield entry;
		}
	}
}

/** Returns null for files that are not pi sessions or cannot be read. */
export async function readSessionSummary(filePath: string, lastActivity: number): Promise<SessionSummary | null> {
	let windows: WindowText | undefined;
	try {
		windows = await readWindows(filePath);
	} catch {
		return null;
	}
	if (!windows) return null;

	let id: string | undefined;
	let name: string | undefined;
	let preview: string | undefined;
	let lastEntryId: string | undefined;

	for (const entry of entriesOf(windows)) {
		if (typeof entry.id === "string") lastEntryId = entry.id;

		if (id === undefined) {
			if (entry.type !== "session" || typeof entry.id !== "string") return null;
			id = entry.id;
			continue;
		}

		if (entry.type === "session_info") {
			name = typeof entry.name === "string" ? entry.name.trim() || undefined : undefined;
			continue;
		}

		if (preview === undefined && entry.type === "message") {
			const text = userMessageText(entry.message);
			if (text) preview = toPreview(text);
		}
	}

	if (id === undefined) return null;
	return { filePath, id, name, preview, lastActivity, lastEntryId };
}

/** The row label: pi's display name when it has one, otherwise the identifier. */
export function sessionLabel(summary: SessionSummary): string {
	return summary.name ?? summary.id;
}

/**
 * Records a display name the way pi does: one appended `session_info` entry,
 * chained onto the last entry the file already has. Existing lines are never
 * rewritten, so a concurrent pi process cannot lose data.
 */
export async function appendSessionName(filePath: string, name: string): Promise<void> {
	const windows = await readWindows(filePath);
	if (!windows) throw new Error(`Cannot read session file: ${filePath}`);

	const trimmed = name.replace(/[\r\n]+/g, " ").trim();
	if (!trimmed) throw new Error("Session name cannot be empty");

	let lastEntryId: string | undefined;
	for (const entry of entriesOf(windows)) {
		if (typeof entry.id === "string") lastEntryId = entry.id;
	}

	let entryId = randomUUID().slice(0, 8);
	while (entryId === lastEntryId) entryId = randomUUID().slice(0, 8);

	const entry = {
		type: "session_info",
		id: entryId,
		parentId: lastEntryId ?? null,
		timestamp: new Date().toISOString(),
		name: trimmed,
	};

	const separator = windows.endsWithNewline ? "" : "\n";
	await appendFile(filePath, `${separator}${JSON.stringify(entry)}\n`, "utf8");
}

async function readOne(filePath: string, options: ListSessionsOptions): Promise<SessionSummary | null> {
	const readSummary = options.readSummary ?? readSessionSummary;
	try {
		const stats = await stat(filePath);
		const cached = options.cache?.get(filePath);
		if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) return cached.summary;

		const summary = await readSummary(filePath, stats.mtimeMs);
		if (summary && options.cache) {
			options.cache.set(filePath, { size: stats.size, mtimeMs: stats.mtimeMs, summary });
		}
		return summary;
	} catch {
		return null;
	}
}

/**
 * Lists a session directory newest first, skipping anything unreadable. A cache
 * lets a caller pay only for files whose identity changed: pi appends on every
 * write, so a grown file always has a new size, and the modification time
 * catches an in-place rewrite by another tool.
 */
export async function listSessions(sessionDir: string, options: ListSessionsOptions = {}): Promise<SessionSummary[]> {
	let names: string[];
	try {
		const entries = await readdir(sessionDir, { withFileTypes: true });
		names = entries
			.filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".jsonl"))
			.map((entry) => join(sessionDir, entry.name));
	} catch {
		return [];
	}

	if (options.cache) {
		const present = new Set(names);
		for (const key of options.cache.keys()) {
			if (dirname(key) === sessionDir && !present.has(key)) options.cache.delete(key);
		}
	}

	const summaries: SessionSummary[] = [];
	for (let index = 0; index < names.length; index += READ_CONCURRENCY) {
		const chunk = names.slice(index, index + READ_CONCURRENCY);
		const results = await Promise.all(chunk.map((filePath) => readOne(filePath, options)));
		for (const result of results) {
			if (result) summaries.push(result);
		}
	}

	return summaries.sort((a, b) => b.lastActivity - a.lastActivity);
}
