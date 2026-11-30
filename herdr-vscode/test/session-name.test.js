// Session-name unit (task 2.2): stable, symlink-insensitive, distinct names.
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, symlinkSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const { sessionNameForFolder } = require("../dist/session-name.js");

test("session names are stable and well-formed", () => {
	const first = sessionNameForFolder(process.cwd());
	const second = sessionNameForFolder(process.cwd());
	assert.equal(first, second);
	assert.match(first, /^vscode-[0-9a-f]{8}$/);
});

test("symlink variants of a folder share one session name", () => {
	const target = mkdtempSync(join(tmpdir(), "herdr-real-"));
	const link = `${target}-link`;
	symlinkSync(target, link);
	try {
		assert.equal(sessionNameForFolder(link), sessionNameForFolder(target));
	} finally {
		require("node:fs").unlinkSync(link);
		require("node:fs").rmdirSync(target);
	}
});

test("different folders map to different session names", () => {
	const a = mkdtempSync(join(tmpdir(), "herdr-a-"));
	const b = mkdtempSync(join(tmpdir(), "herdr-b-"));
	try {
		assert.notEqual(sessionNameForFolder(a), sessionNameForFolder(b));
	} finally {
		require("node:fs").rmdirSync(a);
		require("node:fs").rmdirSync(b);
	}
});
