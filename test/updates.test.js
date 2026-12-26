const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const {
	compareVersions,
	createPiBoltReleaseFetcher,
	createRegistryFetcher,
	findUpdates,
	findUpdatesWithStatus,
	inferRuntimeFromExecutable,
	installedManifestPath,
	mementoValidators,
	npmNameOf,
	parseInstalledVersion,
	parsePiBoltReleaseUrl,
	parseRuntimeVersion,
	parseVersionOutput,
	readInstalledVersion,
	registryPackageUrl,
	updateKey,
} = require("../dist/pi/updates.js");

/** Loads the update service against a minimal vscode stand-in. */
function loadUpdateService() {
	const fake = {
		EventEmitter: class {
			constructor() {
				this.listeners = [];
				this.event = (listener) => {
					this.listeners.push(listener);
					return { dispose: () => {} };
				};
			}
			fire() {
				for (const listener of this.listeners) listener();
			}
			dispose() {
				this.listeners = [];
			}
		},
	};

	const originalLoad = Module._load;
	Module._load = function (request, parent, isMain) {
		if (request === "vscode") return fake;
		return originalLoad.call(this, request, parent, isMain);
	};
	try {
		delete require.cache[require.resolve("../dist/update-service.js")];
		return require("../dist/update-service.js").UpdateService;
	} finally {
		Module._load = originalLoad;
	}
}

async function waitFor(predicate, timeoutMs = 2000) {
	const started = Date.now();
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
}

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

test("a stored validator turns the next check into a 304", async () => {
	const stored = new Map();
	const store = { get: (name) => stored.get(name), set: (name, value) => stored.set(name, value) };
	let calls = 0;
	const fetchImpl = async (_url, init) => {
		calls += 1;
		if (calls === 1) {
			return {
				ok: true,
				status: 200,
				headers: { get: (name) => (name === "etag" ? 'W/"v1"' : null) },
				json: async () => ({ version: "1.2.0" }),
			};
		}
		assert.equal(init.headers["If-None-Match"], 'W/"v1"');
		return {
			ok: false,
			status: 304,
			headers: { get: () => null },
			json: async () => {
				throw new Error("a 304 carries no body");
			},
		};
	};

	const fetcher = createRegistryFetcher(fetchImpl, store);
	assert.equal(await fetcher("tool"), "1.2.0");
	assert.equal(await fetcher("tool"), "1.2.0", "a 304 keeps the known version and is not an error");
});

test("a response without an ETag stores no validator", async () => {
	const stored = new Map();
	const store = { get: (name) => stored.get(name), set: (name, value) => stored.set(name, value) };
	const sent = [];
	const fetchImpl = async (_url, init) => {
		sent.push(init.headers);
		return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ version: "3.0.0" }) };
	};

	const fetcher = createRegistryFetcher(fetchImpl, store);
	assert.equal(await fetcher("tool"), "3.0.0");
	assert.equal(stored.has("tool"), false);
	await fetcher("tool");
	assert.equal(sent[1]["If-None-Match"], undefined, "the next check is a full request");
});

test("validators persist across windows through global storage", () => {
	const values = new Map();
	const memento = {
		get: (key) => values.get(key),
		update: (key, value) => {
			values.set(key, value);
		},
	};

	mementoValidators(memento).set("tool", { etag: 'W/"1"', version: "1.0.0" });
	assert.deepEqual(mementoValidators(memento).get("tool"), { etag: 'W/"1"', version: "1.0.0" });
});

test("a package in both scopes makes one conditional request per check", async () => {
	const stored = new Map();
	const store = { get: (name) => stored.get(name), set: (name, value) => stored.set(name, value) };
	const sent = [];
	const fetchImpl = async (_url, init) => {
		sent.push(init.headers);
		if (init.headers["If-None-Match"]) {
			return { ok: false, status: 304, headers: { get: () => null }, json: async () => ({}) };
		}
		return {
			ok: true,
			status: 200,
			headers: { get: (name) => (name === "etag" ? 'W/"now"' : null) },
			json: async () => ({ version: "1.0.0" }),
		};
	};
	const entries = [
		{ source: "npm:tool", scope: "workspace", kind: "package" },
		{ source: "npm:tool", scope: "global", kind: "package" },
	];
	const options = {
		agentDir: "/agent",
		cwd: "/ws",
		fetchLatest: createRegistryFetcher(fetchImpl, store),
		readVersion: async () => "1.0.0",
	};

	await findUpdates(entries, options);
	assert.equal(sent.length, 1, "one registry question for one package name");
	assert.equal(sent[0]["If-None-Match"], undefined);

	await findUpdates(entries, options);
	assert.equal(sent.length, 2);
	assert.equal(sent[1]["If-None-Match"], 'W/"now"', "the second check is conditional");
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
		readVersion: async (path) => installed.get(path.split(/[/\\]node_modules[/\\]/)[1]?.split(/[/\\]/)[0] ?? ""),
	});

	assert.deepEqual([...updates.keys()], ["global:npm:older"]);
	assert.deepEqual(updates.get("global:npm:older"), { installed: "1.0.0", latest: "2.0.0" });
});

test("update keys distinguish scope", () => {
	assert.equal(updateKey("global", "npm:tool"), "global:npm:tool");
	assert.equal(updateKey("workspace", "npm:tool"), "workspace:npm:tool");
});

test("caps registry requests while still reporting every update", async () => {
	const entries = Array.from({ length: 12 }, (_, index) => ({
		source: `npm:pkg-${index}`,
		scope: "global",
		kind: "package",
	}));

	let inFlight = 0;
	let peak = 0;
	const updates = await findUpdates(entries, {
		agentDir: "/agent",
		readVersion: async () => "1.0.0",
		fetchLatest: async () => {
			inFlight += 1;
			peak = Math.max(peak, inFlight);
			await new Promise((resolve) => setTimeout(resolve, 5));
			inFlight -= 1;
			return "2.0.0";
		},
	});

	assert.ok(peak <= 6, `expected at most 6 registry reads in flight, saw ${peak}`);
	assert.equal(updates.size, 12);
});

test("a refresh during a check queues exactly one more check", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-agent-"));
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	t.after(() => {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	const UpdateService = loadUpdateService();
	const gates = [];
	let checks = 0;
	let inFlight = 0;
	let peak = 0;
	let fired = 0;
	const service = new UpdateService({
		resolver: { resolve: async () => "/fake/pi", invalidate: () => {} },
		configuredPath: () => "",
		readPiVersion: async () => {
			checks += 1;
			inFlight += 1;
			peak = Math.max(peak, inFlight);
			await new Promise((resolve) => gates.push(resolve));
			inFlight -= 1;
			return "1.0.0";
		},
		fetchLatest: async () => "1.0.0",
	});
	service.onDidChange(() => {
		fired += 1;
	});

	service.ensureChecked();
	await waitFor(() => gates.length === 1);
	service.invalidate();
	service.invalidate();
	service.ensureChecked();
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(gates.length, 1, "no second check may start while one runs");

	gates[0]();
	await waitFor(() => gates.length === 2);
	gates[1]();
	await waitFor(() => fired === 2);

	assert.equal(checks, 2, "repeated refreshes collapse into one rerun");
	assert.equal(peak, 1, "checks must never overlap");
	service.dispose();
});

test("a check that finishes after dispose does not fire", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-agent-"));
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	t.after(() => {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	const UpdateService = loadUpdateService();
	const gates = [];
	let fired = 0;
	const service = new UpdateService({
		resolver: { resolve: async () => "/fake/pi", invalidate: () => {} },
		configuredPath: () => "",
		readPiVersion: async () => {
			await new Promise((resolve) => gates.push(resolve));
			return "1.0.0";
		},
		fetchLatest: async () => "1.0.0",
	});
	service.onDidChange(() => {
		fired += 1;
	});

	service.ensureChecked();
	await waitFor(() => gates.length === 1);
	service.dispose();
	gates[0]();
	await new Promise((resolve) => setTimeout(resolve, 20));

	assert.equal(fired, 0, "a disposed service must not publish a late result");
});


test("prerelease identifiers compare by number, not by string", () => {
	assert.ok(compareVersions("1.4.0-beta.2", "1.4.0-beta.10") < 0);
	assert.ok(compareVersions("1.4.0-beta.10", "1.4.0-beta.2") > 0);
	assert.equal(compareVersions("1.4.0-beta.10", "1.4.0-beta.10"), 0);
});

test("prerelease ordering follows SemVer precedence", () => {
	assert.ok(compareVersions("1.0.0-alpha", "1.0.0-alpha.1") < 0, "fewer identifiers rank lower");
	assert.ok(compareVersions("1.0.0-1", "1.0.0-alpha") < 0, "numeric ranks below alphanumeric");
	assert.ok(compareVersions("1.0.0-alpha", "1.0.0") < 0, "release outranks prerelease");
});

test("one package in both scopes asks the registry once", async () => {
	const asked = [];
	const entries = [
		{ source: "npm:shared", scope: "workspace", kind: "package" },
		{ source: "npm:shared", scope: "global", kind: "package" },
		{ source: "npm:other", scope: "global", kind: "package" },
	];
	const updates = await findUpdates(entries, {
		agentDir: "/agent",
		cwd: "/ws",
		fetchLatest: async (name) => {
			asked.push(name);
			return "2.0.0";
		},
		readVersion: async () => "1.0.0",
	});

	assert.deepEqual(asked.sort(), ["other", "shared"], "shared is fetched once");
	assert.equal(updates.size, 3, "each scope still reports its own row");
});

test("the registry request asks for abbreviated metadata and releases rejected bodies", async () => {
	let seen;
	let cancelled = false;
	const fetchLatest = createRegistryFetcher(async (url, init) => {
		seen = { url, accept: init.headers.Accept };
		return { ok: false, body: { cancel: async () => { cancelled = true; } } };
	});

	assert.equal(await fetchLatest("@scope/tool"), undefined);
	assert.equal(seen.url, "https://registry.npmjs.org/@scope%2Ftool/latest");
	assert.equal(seen.accept, "application/vnd.npm.install-v1+json");
	assert.equal(cancelled, true);
});

test("parses Pi-Bolt and stock Pi version banners and infers runtime from executable", () => {
	assert.deepEqual(parseRuntimeVersion("Pi-Bolt 1.6.0, Pi 1.10.0, darwin-arm64, JIT off\n"), {
		runtime: "pi-bolt",
		version: "1.6.0",
		piVersion: "1.10.0",
	});
	assert.deepEqual(parseRuntimeVersion("Pi-Bolt 1.7.2, Pi 1.11.0, win32-x64, JIT off"), {
		runtime: "pi-bolt",
		version: "1.7.2",
		piVersion: "1.11.0",
	});
	assert.deepEqual(parseRuntimeVersion("1.10.0\n"), { runtime: "pi", version: "1.10.0" });
	assert.equal(parseRuntimeVersion("not a version"), undefined);

	assert.equal(inferRuntimeFromExecutable("/usr/local/bin/pi-bolt"), "pi-bolt");
	assert.equal(inferRuntimeFromExecutable("C:\\Users\\dev\\.pi-bolt\\pi-bolt.exe"), "pi-bolt");
	assert.equal(inferRuntimeFromExecutable("/opt/pi-bin"), "pi-bolt");
	assert.equal(inferRuntimeFromExecutable("/usr/local/bin/pi"), "pi");
	assert.equal(inferRuntimeFromExecutable("C:\\Tools\\pi.cmd"), "pi");
});

test("parses Pi-Bolt GitHub release redirects and falls back to npm on error", async () => {
	assert.equal(
		parsePiBoltReleaseUrl("https://github.com/opensec-git/Pi-Bolt/releases/tag/pi-bolt-v1.7.2"),
		"1.7.2",
	);
	assert.equal(parsePiBoltReleaseUrl("https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.6.0-beta.1"), "1.6.0-beta.1");
	assert.equal(parsePiBoltReleaseUrl("https://github.com/opensec-git/Pi-Bolt/releases/latest"), undefined);

	let fallbackCalls = 0;
	const fromRedirect = createPiBoltReleaseFetcher(
		async (_url, init) => {
			assert.equal(init.redirect, "manual");
			return {
				ok: false,
				status: 302,
				headers: {
					get: (name) =>
						name.toLowerCase() === "location"
							? "https://github.com/opensec-git/Pi-Bolt/releases/tag/pi-bolt-v1.7.2"
							: null,
				},
				json: async () => ({}),
			};
		},
		async () => {
			fallbackCalls += 1;
			return "1.6.0";
		},
	);
	assert.equal(await fromRedirect(), "1.7.2");
	assert.equal(fallbackCalls, 0);

	const fromFallback = createPiBoltReleaseFetcher(
		async () => {
			throw new Error("github blocked");
		},
		async (pkg) => {
			assert.equal(pkg, "pi-bolt");
			return "1.7.0";
		},
	);
	assert.equal(await fromFallback(), "1.7.0");
});

test("findUpdatesWithStatus distinguishes confirmed checks from transient failures", async () => {
	const entries = [
		{ source: "npm:ok-old", scope: "global", kind: "package" },
		{ source: "npm:ok-cur", scope: "global", kind: "package" },
		{ source: "npm:flaky", scope: "global", kind: "package" },
	];
	const result = await findUpdatesWithStatus(entries, {
		agentDir: "/agent",
		readVersion: async () => "1.0.0",
		fetchLatest: async (name) => (name === "ok-old" ? "2.0.0" : name === "ok-cur" ? "1.0.0" : undefined),
	});
	assert.deepEqual([...result.updates.keys()], ["global:npm:ok-old"]);
	assert.deepEqual([...result.checkedKeys].sort(), ["global:npm:ok-cur", "global:npm:ok-old"]);
	assert.deepEqual([...result.failedKeys], ["global:npm:flaky"]);
});

test("UpdateService dispatches Pi-Bolt updates, honors TTL/cooldown, and preserves badges across transient errors", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-agent-bolt-"));
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	t.after(() => {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	writeFileSync(
		join(root, "settings.json"),
		JSON.stringify({ piBolt: { packages: ["npm:@meyverick/pi-bolt-relay@0.1.0"] } }),
	);

	const UpdateService = loadUpdateService();
	let clock = 10_000;
	let boltLatest = "1.7.2";
	let npmLatest = "1.11.0";
	let versionOut = "Pi-Bolt 1.6.0, Pi 1.10.0, win32-x64, JIT off";
	let checks = 0;
	let changes = 0;

	const service = new UpdateService({
		resolver: { resolve: async () => "/fake/pi-bolt", invalidate: () => {} },
		configuredPath: () => "",
		now: () => clock,
		ttlMs: 30 * 60 * 1000,
		retryCooldownMs: 60 * 1000,
		readPiVersion: async () => {
			checks += 1;
			return versionOut;
		},
		fetchLatestPiBolt: async () => boltLatest,
		fetchLatest: async () => npmLatest,
	});
	service.onDidChange(() => {
		changes += 1;
	});

	// 1. Detects Pi-Bolt update (1.6.0 -> 1.7.2) and sets runtime to pi-bolt.
	service.ensureChecked();
	await waitFor(() => changes === 1);
	assert.equal(service.runtime, "pi-bolt");
	assert.deepEqual(service.pi, { installed: "1.6.0", latest: "1.7.2" });

	// 2. Fresh within TTL: ensureChecked() is a no-op.
	service.ensureChecked();
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(checks, 1);

	// 3. After TTL, a transient CLI failure preserves the confirmed badge and sets retry cooldown.
	clock += 31 * 60 * 1000;
	boltLatest = undefined;
	service.ensureChecked();
	await waitFor(() => changes === 2);
	assert.deepEqual(service.pi, { installed: "1.6.0", latest: "1.7.2" }, "transient failure must preserve badge");

	// Within retry cooldown, ensureChecked() does not hammer the network.
	clock += 30 * 1000;
	service.ensureChecked();
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(checks, 2);

	// After retry cooldown, retries automatically and clears badge when up to date (even though stock Pi npm is 1.11.0).
	clock += 35 * 1000;
	versionOut = "Pi-Bolt 1.7.2, Pi 1.10.0, win32-x64, JIT off";
	boltLatest = "1.7.2";
	npmLatest = "1.11.0";
	service.ensureChecked();
	await waitFor(() => changes === 3);
	assert.equal(service.pi, undefined, "up-to-date Pi-Bolt must not be compared against stock Pi version");

	// 4. invalidate({ resetState: true }) resets runtime/pi and re-checks immediately.
	versionOut = "1.9.0";
	service.invalidate({ resetState: true });
	await waitFor(() => service.runtime === "pi");
	assert.deepEqual(service.pi, { installed: "1.9.0", latest: "1.11.0" });
	service.dispose();
});
