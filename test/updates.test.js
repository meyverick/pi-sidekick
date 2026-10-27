const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const {
	compareVersions,
	createRegistryFetcher,
	findUpdates,
	installedManifestPath,
	npmNameOf,
	parseInstalledVersion,
	parseVersionOutput,
	readInstalledVersion,
	registryPackageUrl,
	updateKey,
} = require("../dist/pi/updates.js");

test("compares versions by number, not by string", () => {
	assert.ok(compareVersions("1.9.0", "1.10.0") < 0);
	assert.ok(compareVersions("2.0.0", "1.99.99") > 0);
	assert.equal(compareVersions("1.4.0", "1.4.0"), 0);
	assert.equal(compareVersions("v1.4.0", "1.4.0"), 0);
});

test("a release outranks its prereleases", () => {
	assert.ok(compareVersions("1.4.0-beta.1", "1.4.0") < 0);
	assert.ok(compareVersions("1.4.0", "1.4.0-beta.1") > 0);
});

test("unparseable versions compare as equal, so nothing looks outdated", () => {
	assert.equal(compareVersions("nonsense", "1.4.0"), 0);
});

test("extracts the npm name from a source", () => {
	assert.equal(npmNameOf("npm:pi-token-speed"), "pi-token-speed");
	assert.equal(npmNameOf("npm:@scope/tool"), "@scope/tool");
	assert.equal(npmNameOf("npm:@scope/tool@1.2.3"), "@scope/tool");
	assert.equal(npmNameOf("npm:plain@1.2.3"), "plain");
	assert.equal(npmNameOf("git:github.com/user/repo"), undefined);
	assert.equal(npmNameOf("./local/path"), undefined);
});

test("reads a version out of a package manifest", () => {
	assert.equal(parseInstalledVersion({ version: "7.0.0" }), "7.0.0");
	assert.equal(parseInstalledVersion({ version: "" }), undefined);
	assert.equal(parseInstalledVersion({}), undefined);
	assert.equal(parseInstalledVersion(null), undefined);
});

test("locates the installed manifest per scope", () => {
	const roots = { agentDir: "/agent", cwd: "/ws" };
	const global = { source: "npm:tool", scope: "global", kind: "package" };
	const workspace = { source: "npm:@scope/tool", scope: "workspace", kind: "package" };

	assert.equal(installedManifestPath(global, roots), join("/agent", "npm", "node_modules", "tool", "package.json"));
	assert.equal(
		installedManifestPath(workspace, roots),
		join("/ws", ".pi", "npm", "node_modules", "@scope/tool", "package.json"),
	);
	assert.equal(installedManifestPath(workspace, { agentDir: "/agent" }), undefined);
	assert.equal(installedManifestPath({ source: "git:x", scope: "global", kind: "package" }, roots), undefined);
});

test("reads an installed version from disk", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-updates-"));
	try {
		const path = join(dir, "package.json");
		writeFileSync(path, JSON.stringify({ name: "tool", version: "3.2.1" }));
		assert.equal(await readInstalledVersion(path), "3.2.1");
		assert.equal(await readInstalledVersion(join(dir, "missing.json")), undefined);
		writeFileSync(join(dir, "broken.json"), "{ nope");
		assert.equal(await readInstalledVersion(join(dir, "broken.json")), undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("parses the version pi prints", () => {
	assert.equal(parseVersionOutput("1.4.0\n"), "1.4.0");
	assert.equal(parseVersionOutput("pi 1.4.0 (build abc)"), "1.4.0");
	assert.equal(parseVersionOutput("1.4.0-beta.2"), "1.4.0-beta.2");
	assert.equal(parseVersionOutput("no version here"), undefined);
});

test("encodes scoped package names for the registry", () => {
	assert.equal(registryPackageUrl("tool"), "https://registry.npmjs.org/tool/latest");
	assert.equal(registryPackageUrl("@scope/tool"), "https://registry.npmjs.org/@scope%2Ftool/latest");
});

test("the registry fetcher tolerates every failure", async () => {
	const ok = createRegistryFetcher(async () => ({ ok: true, json: async () => ({ version: "2.0.0" }) }));
	assert.equal(await ok("tool"), "2.0.0");

	const notFound = createRegistryFetcher(async () => ({ ok: false, json: async () => ({}) }));
	assert.equal(await notFound("tool"), undefined);

	const offline = createRegistryFetcher(async () => {
		throw new Error("offline");
	});
	assert.equal(await offline("tool"), undefined);
});

test("reports only packages with a newer version", async () => {
	const entries = [
		{ source: "npm:older", scope: "global", kind: "package" },
		{ source: "npm:current", scope: "global", kind: "package" },
		{ source: "npm:unreachable", scope: "global", kind: "package" },
		{ source: "git:github.com/user/repo", scope: "global", kind: "package" },
		{ source: "-builtin:mcp", scope: "global", kind: "resource" },
	];

	const latest = new Map([
		["older", "2.0.0"],
		["current", "1.0.0"],
	]);
	const installed = new Map([
		["older", "1.0.0"],
		["current", "1.0.0"],
		["unreachable", "1.0.0"],
	]);

	const updates = await findUpdates(entries, {
		agentDir: "/agent",
		fetchLatest: async (name) => latest.get(name),
		readVersion: async (path) => installed.get(path.split("/node_modules/")[1]?.split("/")[0] ?? ""),
	});

	assert.deepEqual([...updates.keys()], ["global:npm:older"]);
	assert.deepEqual(updates.get("global:npm:older"), { installed: "1.0.0", latest: "2.0.0" });
});

test("update keys distinguish scope", () => {
	assert.equal(updateKey("global", "npm:tool"), "global:npm:tool");
	assert.equal(updateKey("workspace", "npm:tool"), "workspace:npm:tool");
});
