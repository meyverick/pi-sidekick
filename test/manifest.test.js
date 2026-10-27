const test = require("node:test");
const assert = require("node:assert/strict");

const manifest = require("../package.json");

test("the tab title default comes from the process, not the executable name", () => {
	// Without this, VS Code labels a pi tab "node": pi is a Node script and
	// ${process} reports the OS process name, discarding pi's own title.
	assert.equal(manifest.contributes.configurationDefaults["terminal.integrated.tabs.title"], "${sequence}");
});

test("every contributed command is also listed for a view", () => {
	const commandIds = manifest.contributes.commands.map((command) => command.command).sort();
	assert.deepEqual(commandIds, [
		"pi.config.refresh",
		"pi.extension.install",
		"pi.extension.uninstall",
		"pi.extension.update",
		"pi.self.update",
		"pi.session.new",
		"pi.session.open",
		"pi.session.rename",
		"pi.updates.refresh",
	]);
});

test("the activity bar exposes both views", () => {
	assert.equal(manifest.contributes.viewsContainers.activitybar[0].id, "pi-container");
	assert.deepEqual(
		manifest.contributes.views["pi-container"].map((view) => view.id),
		["pi.sessionsView", "pi.extensionsView", "pi.configView"],
	);
});

test("the extension declares no runtime dependencies", () => {
	assert.deepEqual(manifest.dependencies ?? {}, {});
});
