// Scaffold test (task 2.1): the manifest contributes the Herdr container,
// tree view, commands, and executable-path configuration.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("manifest contributes the Herdr activity-bar container and tree view", () => {
	const containers = manifest.contributes.viewsContainers.activitybar;
	assert.ok(containers.some((c) => c.id === "herdr-container"));
	const views = manifest.contributes.views["herdr-container"];
	assert.ok(views.some((v) => v.id === "herdr.treeView"));
});

test("manifest contributes open, focus, and refresh commands", () => {
	const ids = manifest.contributes.commands.map((c) => c.command);
	for (const id of ["herdr.focusOrOpen", "herdr.tree.focus", "herdr.tree.refresh"]) {
		assert.ok(ids.includes(id), `missing command ${id}`);
	}
});

test("manifest exposes the herdr executable path setting", () => {
	const props = manifest.contributes.configuration.properties;
	assert.equal(typeof props["herdr.executablePath"], "object");
});
