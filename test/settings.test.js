const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const {
	applyPiBoltPackageOverlay,
	isPiBoltRelayInstalled,
	isPiTeamInstalled,
	listPackages,
	npmPackageName,
	packageVersion,
	readSettingsFile,
} = require("../dist/pi/settings.js");

function tempDir() {
	const dir = mkdtempSync(join(tmpdir(), "pi-settings-"));
	return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function writeSettings(dir, name, value) {
	const file = join(dir, name);
	writeFileSync(file, JSON.stringify(value));
	return file;
}

test("reads packages and extension resources from one file", async () => {
	const { dir, cleanup } = tempDir();
	try {
		const file = writeSettings(dir, "settings.json", {
			packages: ["npm:pi-mcp-adapter"],
			extensions: ["-builtin:mcp"],
			sessionDir: "/sessions",
		});
		const settings = await readSettingsFile(file);
		assert.deepEqual(settings.packages, ["npm:pi-mcp-adapter"]);
		assert.deepEqual(settings.resources, ["-builtin:mcp"]);
		assert.equal(settings.sessionDir, "/sessions");
	} finally {
		cleanup();
	}
});

test("a missing settings file yields undefined", async () => {
	assert.equal(await readSettingsFile(join(tmpdir(), "pi-missing-settings.json")), undefined);
});

test("malformed settings yield undefined", async () => {
	const { dir, cleanup } = tempDir();
	try {
		const file = join(dir, "broken.json");
		writeFileSync(file, "{ not json");
		assert.equal(await readSettingsFile(file), undefined);
	} finally {
		cleanup();
	}
});

test("lists both scopes with the right kinds", async () => {
	const { dir, cleanup } = tempDir();
	try {
		const globalSettings = writeSettings(dir, "global.json", {
			packages: ["npm:pi-mcp-adapter@1.2.3"],
			extensions: ["-builtin:mcp"],
		});
		const workspaceSettings = writeSettings(dir, "workspace.json", {
			packages: ["npm:@scope/local-tool"],
			extensions: ["./local/ext.js"],
		});

		const entries = await listPackages({ globalSettings, workspaceSettings });
		assert.equal(entries.length, 4);

		const workspacePackage = entries.find((entry) => entry.scope === "workspace" && entry.kind === "package");
		assert.equal(workspacePackage.source, "npm:@scope/local-tool");
		assert.equal(workspacePackage.version, undefined);

		const globalPackage = entries.find((entry) => entry.scope === "global" && entry.kind === "package");
		assert.equal(globalPackage.version, "1.2.3");

		assert.equal(entries.filter((entry) => entry.kind === "resource").length, 2);
	} finally {
		cleanup();
	}
});

test("a workspace without settings still lists global packages", async () => {
	const { dir, cleanup } = tempDir();
	try {
		const globalSettings = writeSettings(dir, "global.json", { packages: ["npm:only-global"] });
		const entries = await listPackages({ globalSettings, workspaceSettings: join(dir, "absent.json") });
		assert.equal(entries.length, 1);
		assert.equal(entries[0].scope, "global");
	} finally {
		cleanup();
	}
});

test("no settings anywhere lists nothing", async () => {
	const entries = await listPackages({
		globalSettings: join(tmpdir(), "pi-none-global.json"),
		workspaceSettings: join(tmpdir(), "pi-none-workspace.json"),
	});
	assert.deepEqual(entries, []);
});

test("extracts a version from an npm source", () => {
	assert.equal(packageVersion("npm:pi-mcp-adapter@1.2.3"), "1.2.3");
	assert.equal(packageVersion("npm:@scope/name@0.4.0"), "0.4.0");
	assert.equal(packageVersion("npm:@scope/name"), undefined);
	assert.equal(packageVersion("npm:name"), undefined);
	assert.equal(packageVersion("git:github.com/user/repo"), undefined);
	assert.equal(packageVersion("./local/path"), undefined);
});

test("extracts a package name from an npm source", () => {
	assert.equal(npmPackageName("npm:pi-mcp-adapter@1.2.3"), "pi-mcp-adapter");
	assert.equal(npmPackageName("npm:@scope/name@0.4.0"), "@scope/name");
	assert.equal(npmPackageName("npm:@scope/name"), "@scope/name");
	assert.equal(npmPackageName("npm:name"), "name");
	assert.equal(npmPackageName("git:github.com/user/repo"), undefined);
});

function entry(source, scope = "global") {
	return { source, scope, kind: "package" };
}

test("pi-team is detected from an npm source in either scope", async () => {
	const dirs = { global: tmpdir(), workspace: tmpdir() };
	assert.equal(await isPiTeamInstalled([entry("npm:@meyverick/pi-team@0.3.0")], dirs), true);
	assert.equal(await isPiTeamInstalled([entry("npm:@meyverick/pi-team", "workspace")], dirs), true);
});

test("pi-team is detected from a local path resolved against its settings folder", async () => {
	const { dir, cleanup } = tempDir();
	try {
		mkdirSync(join(dir, "team"));
		writeFileSync(join(dir, "team", "package.json"), JSON.stringify({ name: "@meyverick/pi-team" }));
		const dirs = { global: join(dir, "global-home"), workspace: dir };
		assert.equal(await isPiTeamInstalled([entry("./team", "workspace")], dirs), true, "resolved against the workspace settings folder");
		assert.equal(await isPiTeamInstalled([entry("./team")], dirs), false, "the global entry resolves against the global folder");
	} finally {
		cleanup();
	}
});

test("a local package with another name is not pi-team", async () => {
	const { dir, cleanup } = tempDir();
	try {
		mkdirSync(join(dir, "tool"));
		writeFileSync(join(dir, "tool", "package.json"), JSON.stringify({ name: "pi-something-else" }));
		assert.equal(await isPiTeamInstalled([entry("./tool")], { global: dir }), false);
	} finally {
		cleanup();
	}
});

test("no pi-team entry means not installed", async () => {
	assert.equal(await isPiTeamInstalled([], { global: tmpdir() }), false);
	assert.equal(await isPiTeamInstalled([entry("npm:pi-mcp-adapter")], { global: tmpdir() }), false);
	assert.equal(await isPiTeamInstalled([entry("git:github.com/user/repo")], { global: tmpdir() }), false);
});

test("an unreadable local package fails closed", async () => {
	const { dir, cleanup } = tempDir();
	try {
		assert.equal(await isPiTeamInstalled([entry("./missing")], { global: dir }), false);
		mkdirSync(join(dir, "broken"));
		writeFileSync(join(dir, "broken", "package.json"), "{ not json");
		assert.equal(await isPiTeamInstalled([entry("./broken")], { global: dir }), false);
	} finally {
		cleanup();
	}
});

test("reads sidekick.executable and piBolt.packages including object sources", async () => {
	const { dir, cleanup } = tempDir();
	try {
		const file = writeSettings(dir, "settings.json", {
			packages: ["npm:a", { source: "npm:b@1.0.0" }],
			piBolt: {
				packages: ["-npm:a", { source: "npm:c@2.0.0" }],
			},
			sidekick: {
				executable: "  pi-bolt  ",
			},
		});
		const settings = await readSettingsFile(file);
		assert.deepEqual(settings.packages, ["npm:a", "npm:b@1.0.0"]);
		assert.deepEqual(settings.piBoltPackages, ["-npm:a", "npm:c@2.0.0"]);
		assert.equal(settings.sidekickExecutable, "pi-bolt");

		const blankFile = writeSettings(dir, "blank.json", {
			sidekick: { executable: "   " },
		});
		const blank = await readSettingsFile(blankFile);
		assert.equal(blank.sidekickExecutable, undefined);
	} finally {
		cleanup();
	}
});

test("applyPiBoltPackageOverlay adds, replaces in place, and excludes by identity", () => {
	const base = "/agent";
	const result = applyPiBoltPackageOverlay(
		["npm:alpha@1.0.0", "npm:beta@1.0.0", "git:github.com/user/repo@v1", "./local-pkg"],
		["-npm:beta", "npm:alpha@2.0.0", "git:github.com/user/repo@v2", "-./local-pkg", "npm:gamma"],
		base,
	);
	assert.deepEqual(result, ["npm:alpha@2.0.0", "git:github.com/user/repo@v2", "npm:gamma"]);
});

test("listPackages applies piBolt.packages only under pi-bolt runtime", async () => {
	const { dir, cleanup } = tempDir();
	try {
		const globalSettings = writeSettings(dir, "global.json", {
			packages: ["npm:shared@1.0.0", "npm:@meyverick/pi-team@0.6.0"],
			piBolt: {
				packages: ["-npm:@meyverick/pi-team", "npm:shared@2.0.0", "npm:@meyverick/pi-bolt-relay@0.1.0"],
			},
		});

		const stockEntries = await listPackages({ globalSettings, runtime: "pi" });
		assert.deepEqual(
			stockEntries.map((item) => item.source),
			["npm:shared@1.0.0", "npm:@meyverick/pi-team@0.6.0"],
		);
		assert.equal(await isPiTeamInstalled(stockEntries, { global: dir }), true);
		assert.equal(await isPiBoltRelayInstalled(stockEntries, { global: dir }), false);

		const boltEntries = await listPackages({ globalSettings, runtime: "pi-bolt" });
		assert.deepEqual(
			boltEntries.map((item) => item.source),
			["npm:shared@2.0.0", "npm:@meyverick/pi-bolt-relay@0.1.0"],
		);
		assert.equal(await isPiTeamInstalled(boltEntries, { global: dir }), false);
		assert.equal(await isPiBoltRelayInstalled(boltEntries, { global: dir }), true);
	} finally {
		cleanup();
	}
});

test("pi-bolt-relay is detected from both npm and local path sources", async () => {
	const { dir, cleanup } = tempDir();
	try {
		assert.equal(
			await isPiBoltRelayInstalled([entry("npm:@meyverick/pi-bolt-relay@0.1.0")], { global: dir }),
			true,
		);
		mkdirSync(join(dir, "relay"));
		writeFileSync(join(dir, "relay", "package.json"), JSON.stringify({ name: "@meyverick/pi-bolt-relay" }));
		assert.equal(await isPiBoltRelayInstalled([entry("./relay")], { global: dir }), true);
		assert.equal(await isPiBoltRelayInstalled([entry("npm:something-else")], { global: dir }), false);
	} finally {
		cleanup();
	}
});
