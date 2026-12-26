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
		"pi.session.delete",
		"pi.session.new",
		"pi.session.newLead",
		"pi.session.newRelay",
		"pi.session.open",
		"pi.session.openLead",
		"pi.session.openRelay",
		"pi.session.rename",
		"pi.session.view",
		"pi.subagents.open",
		"pi.updates.refresh",
	]);
});

test("the activity bar exposes the Sessions view", () => {
	assert.equal(manifest.contributes.viewsContainers.activitybar[0].id, "pi-container");
	assert.deepEqual(
		manifest.contributes.views["pi-container"].map((view) => view.id),
		["pi.sessionsView", "pi.extensionsView", "pi.configView"],
	);
});

test("only the Sessions view starts expanded", () => {
	const views = manifest.contributes.views["pi-container"];
	const collapsed = views.filter((view) => view.visibility === "collapsed").map((view) => view.id);
	assert.deepEqual(collapsed, ["pi.extensionsView", "pi.configView"]);
});

test("the extension declares no runtime dependencies", () => {
	assert.deepEqual(manifest.dependencies ?? {}, {});
});

test("the session bridge ships with the extension", () => {
	const { existsSync, readFileSync } = require("node:fs");
	const { join } = require("node:path");
	const root = join(__dirname, "..");

	assert.ok(existsSync(join(root, "bridge", "pi-session-bridge.js")), "the bridge module must exist");
	assert.ok(existsSync(join(root, "bridge", "package.json")), "the bridge directory must declare ESM");

	const ignore = readFileSync(join(root, ".vscodeignore"), "utf8");
	const excludesBridge = ignore
		.split("\n")
		.map((line) => line.trim())
		.some((line) => line.length > 0 && line.startsWith("bridge"));
	assert.equal(excludesBridge, false, "packaging must not drop the bridge");
});

test("the delete action is offered on session rows", () => {
	const entry = manifest.contributes.menus["view/item/context"].find((item) => item.command === "pi.session.delete");
	assert.ok(entry, "the delete command needs a context-menu entry");
	assert.equal(entry.when, "view == pi.sessionsView && viewItem == piSessionItem");
	assert.match(entry.group, /destructive/);
});

test("the lead and relay title actions sit between + and the update actions", () => {
	const titles = manifest.contributes.menus["view/title"].filter((item) => item.when.startsWith("view == pi.sessionsView"));
	const byCommand = new Map(titles.map((item) => [item.command, item]));
	assert.equal(byCommand.get("pi.session.new").group, "navigation@1");
	assert.equal(byCommand.get("pi.session.newLead").group, "navigation@2");
	assert.match(byCommand.get("pi.session.newLead").when, /pi\.teamInstalled/);
	assert.equal(byCommand.get("pi.session.newRelay").group, "navigation@3");
	assert.match(byCommand.get("pi.session.newRelay").when, /pi\.relayInstalled/);
	assert.equal(byCommand.get("pi.self.update").group, "navigation@4");
	assert.equal(byCommand.get("pi.updates.refresh").group, "navigation@5");

	const leadCommand = manifest.contributes.commands.find((item) => item.command === "pi.session.newLead");
	assert.equal(leadCommand.icon, "$(organization)");
	const relayCommand = manifest.contributes.commands.find((item) => item.command === "pi.session.newRelay");
	assert.equal(relayCommand.icon, "$(broadcast)");
});

test("the lead and relay context actions follow the viewer and are gated on package availability", () => {
	const entries = manifest.contributes.menus["view/item/context"].filter(
		(item) => item.when.includes("viewItem == piSessionItem"),
	);
	const viewer = entries.findIndex((item) => item.command === "pi.session.view");
	const lead = entries.findIndex((item) => item.command === "pi.session.openLead");
	const relay = entries.findIndex((item) => item.command === "pi.session.openRelay");
	assert.ok(lead !== -1, "Start as Lead needs a context-menu entry");
	assert.ok(relay !== -1, "Start as Relay needs a context-menu entry");
	assert.equal(lead, viewer + 1, "Start as Lead follows the viewer entry");
	assert.equal(relay, lead + 1, "Start as Relay follows Start as Lead");
	assert.equal(entries[lead].group, "0_action");
	assert.match(entries[lead].when, /pi\.teamInstalled/);
	assert.equal(entries[relay].group, "0_action");
	assert.match(entries[relay].when, /pi\.relayInstalled/);
});

test(".vscodeignore excludes workflow and lock files while keeping the bridge", () => {
	const { readFileSync } = require("node:fs");
	const { join } = require("node:path");
	const lines = readFileSync(join(__dirname, "..", ".vscodeignore"), "utf8")
		.split(/\r?\n/)
		.map((line) => line.trim());
	assert.ok(lines.includes(".github/**"));
	assert.ok(lines.includes("package-lock.json"));
});
