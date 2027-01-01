const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const {
	installArgs,
	normalizeInstallSource,
	removeArgs,
	sessionArgs,
	updateArgs,
} = require("../dist/pi/commands.js");
const {
	defaultDeps,
	findOnPath,
	MUTATING_TIMEOUT_MS,
	PiExecutableNotFoundError,
	PiExecutableResolver,
	PROBE_TIMEOUT_MS,
	runPi,
	VERSION_PROBE_TIMEOUT_MS,
} = require("../dist/pi/executable.js");

test("update passes the source and no scope flag", () => {
	assert.deepEqual(updateArgs("npm:pi-mcp-adapter"), ["update", "npm:pi-mcp-adapter"]);
});

test("removal uses -l for workspace scope", () => {
	assert.deepEqual(removeArgs("npm:tool", "workspace"), ["remove", "npm:tool", "-l"]);
});

test("removal has no -l for global scope", () => {
	assert.deepEqual(removeArgs("npm:tool", "global"), ["remove", "npm:tool"]);
});

test("session arguments carry the absolute file when resuming", () => {
	assert.deepEqual(sessionArgs("/tmp/a.jsonl"), ["--session", "/tmp/a.jsonl"]);
	assert.deepEqual(sessionArgs(), []);
});

test("relay flag is appended after the session file, or alone for a new session", () => {
	assert.deepEqual(sessionArgs("/tmp/a.jsonl", { mode: "relay" }), ["--session", "/tmp/a.jsonl", "--relay"]);
	assert.deepEqual(sessionArgs(undefined, { mode: "relay" }), ["--relay"]);
	assert.deepEqual(sessionArgs("/tmp/a.jsonl", { mode: "plain" }), ["--session", "/tmp/a.jsonl"]);
	assert.deepEqual(sessionArgs("/tmp/a.jsonl"), ["--session", "/tmp/a.jsonl"]);
	assert.deepEqual(sessionArgs(undefined, { mode: "plain" }), []);
});

test("install adds -l only for the workspace scope", () => {
	assert.deepEqual(installArgs("npm:tool", "workspace"), ["install", "npm:tool", "-l"]);
	assert.deepEqual(installArgs("npm:tool", "global"), ["install", "npm:tool"]);
});

test("a bare package name becomes an npm source", () => {
	assert.equal(normalizeInstallSource("pi-token-speed"), "npm:pi-token-speed");
	assert.equal(normalizeInstallSource("  @scope/tool  "), "npm:@scope/tool");
});

test("a prefixed source is left alone", () => {
	assert.equal(normalizeInstallSource("npm:pi-token-speed"), "npm:pi-token-speed");
	assert.equal(normalizeInstallSource("git:github.com/user/repo"), "git:github.com/user/repo");
	assert.equal(normalizeInstallSource("git@github.com:user/repo.git"), "git@github.com:user/repo.git");
	assert.equal(normalizeInstallSource("https://github.com/user/repo"), "https://github.com/user/repo");
});

test("a local path is left alone", () => {
	assert.equal(normalizeInstallSource("./local/path"), "./local/path");
	assert.equal(normalizeInstallSource("~/plugins/tool"), "~/plugins/tool");
	assert.equal(normalizeInstallSource("/opt/tool"), "/opt/tool");
});

test("a pasted install command is reduced to its source", () => {
	assert.equal(normalizeInstallSource("pi install npm:pi-token-speed"), "npm:pi-token-speed");
	assert.equal(normalizeInstallSource("pi install pi-token-speed -l"), "npm:pi-token-speed");
	assert.equal(normalizeInstallSource("pi install npm:x --local"), "npm:x");
	assert.equal(normalizeInstallSource('  "pi install npm:x"  '), "npm:x");
	assert.equal(normalizeInstallSource("pi-bolt install npm:pi-token-speed -l"), "npm:pi-token-speed");
	assert.equal(normalizeInstallSource("pi-bolt install @meyverick/pi-bolt-relay"), "npm:@meyverick/pi-bolt-relay");
});

test("quotes around a bare name are removed", () => {
	assert.equal(normalizeInstallSource("'pi-token-speed'"), "npm:pi-token-speed");
});

test("empty input installs nothing", () => {
	assert.equal(normalizeInstallSource(""), undefined);
	assert.equal(normalizeInstallSource("   "), undefined);
	assert.equal(normalizeInstallSource("pi install "), undefined);
});

function existsSet(paths) {
	return async (candidate) => paths.has(candidate);
}

test("finds an executable on PATH", async () => {
	const found = await findOnPath("pi", "/opt/bin:/usr/local/bin", existsSet(new Set(["/usr/local/bin/pi"])), "darwin");
	assert.equal(found, "/usr/local/bin/pi");
});

test("returns undefined when PATH has no match", async () => {
	assert.equal(await findOnPath("pi", "/usr/bin", existsSet(new Set()), "darwin"), undefined);
	assert.equal(await findOnPath("pi", undefined, existsSet(new Set()), "darwin"), undefined);
});

test("uses the configured path without probing the shell", async () => {
	let shellCalls = 0;
	const resolver = new PiExecutableResolver({
		env: { PATH: "/usr/bin" },
		platform: "darwin",
		exists: existsSet(new Set(["/custom/pi"])),
		runShell: async () => {
			shellCalls += 1;
			return "/from/shell";
		},
	});

	assert.equal(await resolver.resolve("/custom/pi"), "/custom/pi");
	assert.equal(shellCalls, 0);
});

test("prefers PATH over the login shell", async () => {
	let shellCalls = 0;
	const resolver = new PiExecutableResolver({
		env: { PATH: "/opt/bin" },
		platform: "darwin",
		exists: existsSet(new Set(["/opt/bin/pi"])),
		runShell: async () => {
			shellCalls += 1;
			return "/from/shell";
		},
	});

	assert.equal(await resolver.resolve(""), "/opt/bin/pi");
	assert.equal(shellCalls, 0);
});

test("falls back to the login shell and memoizes the result", async () => {
	let shellCalls = 0;
	const resolver = new PiExecutableResolver({
		env: { PATH: "" },
		platform: "darwin",
		homeDir: "/home/test",
		exists: existsSet(new Set(["/usr/local/bin/pi"])),
		runShell: async (file, args) => {
			shellCalls += 1;
			assert.equal(file, "/bin/zsh");
			assert.deepEqual(args, ["-lic", "command -v pi-bolt || command -v pi"]);
			return "/usr/local/bin/pi\n";
		},
	});

	assert.equal(await resolver.resolve(""), "/usr/local/bin/pi");
	assert.equal(await resolver.resolve(""), "/usr/local/bin/pi");
	assert.equal(shellCalls, 1, "the shell probe must run at most once per window");

	resolver.invalidate();
	assert.equal(await resolver.resolve(""), "/usr/local/bin/pi");
	assert.equal(shellCalls, 2, "invalidating re-resolves");
});

test("reports an actionable error when nothing resolves", async () => {
	const resolver = new PiExecutableResolver({
		env: { PATH: "" },
		platform: "darwin",
		exists: existsSet(new Set()),
		runShell: async () => "",
	});

	await assert.rejects(() => resolver.resolve(""), (error) => {
		assert.ok(error instanceof PiExecutableNotFoundError);
		assert.match(error.message, /pi\.executablePath/);
		return true;
	});
});

test("a failed resolution is reused for five seconds", async () => {
	const available = new Set();
	let probes = 0;
	let clock = 1_000;
	const resolver = new PiExecutableResolver({
		env: { PATH: "/opt/bin" },
		platform: "darwin",
		exists: async (candidate) => {
			probes += 1;
			return available.has(candidate);
		},
		runShell: async () => "",
		now: () => clock,
	});

	await assert.rejects(() => resolver.resolve(""));
	const afterFirst = probes;
	assert.ok(afterFirst > 0, "the first attempt probes");

	await assert.rejects(() => resolver.resolve(""));
	assert.equal(probes, afterFirst, "a second attempt inside the window reuses the failure");

	available.add("/opt/bin/pi");
	clock += 5_000;
	assert.equal(await resolver.resolve(""), "/opt/bin/pi", "the window expiring finds an installed pi");
});

test("invalidating drops a remembered failure", async () => {
	const available = new Set();
	const resolver = new PiExecutableResolver({
		env: { PATH: "/opt/bin" },
		platform: "darwin",
		exists: async (candidate) => available.has(candidate),
		runShell: async () => "",
	});

	await assert.rejects(() => resolver.resolve(""));
	available.add("/opt/bin/pi");
	resolver.invalidate();
	assert.equal(await resolver.resolve(""), "/opt/bin/pi");
});

test("ignores an empty shell probe result", async () => {
	const resolver = new PiExecutableResolver({
		env: { PATH: "" },
		platform: "darwin",
		exists: existsSet(new Set()),
		runShell: async () => "   \n",
	});
	await assert.rejects(() => resolver.resolve(""));
});

test("runPi returns stdout on success and pi's stderr on failure", async () => {
	assert.equal(await runPi(process.execPath, ["-e", "process.stdout.write('done')"]), "done");
	await assert.rejects(
		() => runPi(process.execPath, ["-e", "process.stderr.write('boom: bad source'); process.exit(3)"]),
		(error) => {
			assert.equal(error.message, "boom: bad source");
			return true;
		},
	);
});

test("probes and mutations use different budgets", () => {
	assert.equal(PROBE_TIMEOUT_MS, 5_000);
	assert.equal(VERSION_PROBE_TIMEOUT_MS, 10_000);
	assert.equal(MUTATING_TIMEOUT_MS, 600_000);
});

test("a hung command is terminated together with its children", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-timeout-"));
	const marker = join(dir, "survived");
	// The grandchild outlives the direct child unless the whole tree is
	// killed: a process-group signal on POSIX, taskkill /T on Windows.
	const grandchild = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(marker)}, ""), 1000)`;
	const parent = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); setInterval(() => {}, 1000);`;
	try {
		await assert.rejects(() => runPi(process.execPath, ["-e", parent], undefined, 100), /timed out/);
		await new Promise((resolve) => setTimeout(resolve, 1500));
		assert.equal(existsSync(marker), false, "the grandchild must not outlive the timeout");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("multi-byte output survives chunk boundaries", async () => {
	const out = await runPi(process.execPath, ["-e", "process.stdout.write('é'.repeat(200000))"]);
	assert.equal(out.length, 200000);
	assert.equal(out, "é".repeat(200000));
});

test("output beyond the cap is truncated, not buffered", async () => {
	const out = await runPi(process.execPath, ["-e", 'process.stdout.write("x".repeat(1500000))']);
	assert.equal(out.length, 1024 * 1024);
});

test("an already-cancelled token rejects without spawning", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-cancel-"));
	const marker = join(dir, "spawned");
	try {
		const token = {
			isCancellationRequested: true,
			onCancellationRequested: () => ({ dispose: () => {} }),
		};
		await assert.rejects(
			() =>
				runPi(process.execPath, ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`], undefined, 1000, token),
			/cancelled/,
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(existsSync(marker), false, "no child was spawned");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a cancelled command is killed even when it ignores SIGTERM", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-cancel-"));
	const marker = join(dir, "pid");
	const script = `process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`;
	let timer;
	const token = {
		isCancellationRequested: false,
		onCancellationRequested(listener) {
			timer = setTimeout(listener, 200);
			return { dispose: () => clearTimeout(timer) };
		},
	};
	try {
		const started = Date.now();
		await assert.rejects(() => runPi(process.execPath, ["-e", script], undefined, 60_000, token), /cancelled/);
		assert.ok(Date.now() - started < 5_000, "cancellation settles immediately");

		const pid = Number(readFileSync(marker, "utf8").trim());
		const deadline = Date.now() + 3_000;
		let alive = true;
		while (alive && Date.now() < deadline) {
			try {
				process.kill(pid, 0);
			} catch {
				alive = false;
			}
			if (alive) await new Promise((resolve) => setTimeout(resolve, 50));
		}
		assert.equal(alive, false, "the process group must not outlive the cancellation");
	} finally {
		try {
			process.kill(Number(readFileSync(marker, "utf8").trim()), "SIGKILL");
		} catch {
			// Already gone or never recorded.
		}
		rmSync(dir, { recursive: true, force: true });
	}
});

// Windows tree-kill tests: the taskkill path taken by signalTree exists only
// on win32, so both skip elsewhere.
const win32Only =
	process.platform === "win32" ? false : "Windows taskkill tree-kill does not exist on this platform";

async function withEnv(patch, run) {
	const previous = new Map(Object.keys(patch).map((key) => [key, process.env[key]]));
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		return await run();
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitForPidDeath(pid) {
	const deadline = Date.now() + 3_000;
	while (pidAlive(pid) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.equal(pidAlive(pid), false, "the cancelled process must die");
}

async function readPidFile(pidFile) {
	const deadline = Date.now() + 3_000;
	while (!existsSync(pidFile) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	return Number(readFileSync(pidFile, "utf8").trim());
}

function cancelAfter(ms) {
	let timer;
	return {
		isCancellationRequested: false,
		onCancellationRequested(listener) {
			timer = setTimeout(listener, ms);
			return { dispose: () => clearTimeout(timer) };
		},
	};
}

function findCsc() {
	const realRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
	return [
		join(realRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
		join(realRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
	].find((candidate) => existsSync(candidate));
}

/**
 * Compiles a fake taskkill.exe that appends "ran" to logPath on every
 * invocation and exits 0. With kill=true it also kills the /pid target;
 * with kill=false it kills nothing, so a caller trusting its exit 0 leaves
 * the target alive. A renamed node.exe cannot stand in: starting node under
 * a fake SystemRoot crashes its CSPRNG init.
 */
function compileFakeTaskkill(csc, sourcePath, exePath, logPath, kill) {
	const killBlock = kill
		? "for(int i=0;i<args.Length-1;i++){if(args[i]==\"/pid\"){int pid;" +
			"if(int.TryParse(args[i+1],out pid)){try{Process.GetProcessById(pid).Kill();}catch{}}}}"
		: "";
	writeFileSync(
		sourcePath,
		"using System;using System.Diagnostics;using System.IO;" +
			"class P{static int Main(string[] args){" +
			`File.AppendAllText(${JSON.stringify(logPath)},"ran\\n");` +
			killBlock +
			"return 0;}}",
	);
	require("node:child_process").execFileSync(csc, ["/nologo", `/out:${exePath}`, sourcePath]);
}

test("a PATH-planted taskkill is not run on Windows", { skip: win32Only }, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-taskkill-path-"));
	const bin = join(dir, "bin");
	mkdirSync(bin, { recursive: true });
	const plantedMarker = join(dir, "planted-ran");
	writeFileSync(plantedMarker, "");
	const csc = findCsc();
	if (!csc) {
		t.skip("csc.exe not available to build the planted taskkill.exe");
		rmSync(dir, { recursive: true, force: true });
		return;
	}
	// A compiled taskkill.exe in the first PATH dir: bare spawnSync("taskkill")
	// finds and runs it (a .cmd shim never runs that way), its exit 0 then
	// suppresses the child.kill fallback and leaves the child alive.
	compileFakeTaskkill(csc, join(dir, "planted.cs"), join(bin, "taskkill.exe"), plantedMarker, false);
	const pidFile = join(dir, "pid");
	const script = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
	try {
		await withEnv({ PATH: `${bin};${process.env.PATH ?? ""}` }, async () => {
			await assert.rejects(
				() => runPi(process.execPath, ["-e", script], undefined, 60_000, cancelAfter(300)),
				/cancelled/,
			);
		});
		const pid = await readPidFile(pidFile);
		await waitForPidDeath(pid);
		assert.equal(readFileSync(plantedMarker, "utf8"), "", "the planted taskkill.exe must never run");
	} finally {
		try {
			process.kill(await readPidFile(pidFile).catch(() => 0), "SIGKILL");
		} catch {
			// Already gone or never recorded.
		}
		rmSync(dir, { recursive: true, force: true });
	}
});

test("one cancel issues one Windows tree kill", { skip: win32Only }, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-taskkill-once-"));
	const fakeRoot = join(dir, "root");
	const system32 = join(fakeRoot, "System32");
	mkdirSync(system32, { recursive: true });
	const calls = join(dir, "calls.txt");
	writeFileSync(calls, "");
	const csc = findCsc();
	if (!csc) {
		t.skip("csc.exe not available to build the fake taskkill.exe");
		rmSync(dir, { recursive: true, force: true });
		return;
	}
	const fakeTaskkill = join(system32, "taskkill.exe");
	compileFakeTaskkill(csc, join(dir, "fake-taskkill.cs"), fakeTaskkill, calls, true);
	const pidFile = join(dir, "pid");
	const script = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
	const originalSystemRoot = process.env.SystemRoot;
	try {
		let fireCancel;
		const token = {
			isCancellationRequested: false,
			onCancellationRequested(listener) {
				fireCancel = listener;
				return { dispose: () => {} };
			},
		};
		const pending = runPi(process.execPath, ["-e", script], undefined, 60_000, token);
		const pid = await readPidFile(pidFile);
		// Point taskkill resolution at the fake only now: the child already
		// started under the real SystemRoot and must not inherit the fake.
		// The fake stays in place until after the grace-window wait and the
		// assertion below (restored in the outer finally): restoring it at
		// rejection would let a stray grace kill reach the real taskkill
		// unlogged and this test would pass vacuously.
		process.env.SystemRoot = fakeRoot;
		fireCancel();
		await assert.rejects(pending, /cancelled/);
		await waitForPidDeath(pid);
		// Outlast the 2s POSIX grace timer: a second kill would append a line.
		await new Promise((resolve) => setTimeout(resolve, 2_600));
		assert.deepEqual(
			readFileSync(calls, "utf8").trim().split("\n").filter(Boolean),
			["ran"],
			"exactly one tree kill per cancel",
		);
	} finally {
		if (originalSystemRoot === undefined) delete process.env.SystemRoot;
		else process.env.SystemRoot = originalSystemRoot;
		try {
			process.kill(await readPidFile(pidFile).catch(() => 0), "SIGKILL");
		} catch {
			// Already gone or never recorded.
		}
		rmSync(dir, { recursive: true, force: true });
	}
});

test("PATH probing stops at the first match", async () => {
	const calls = [];
	const found = await findOnPath(
		"pi",
		"/a:/b:/c",
		async (candidate) => {
			calls.push(candidate);
			return candidate === "/a/pi" || candidate === "/b/pi";
		},
		"darwin",
	);
	assert.equal(found, "/a/pi");
	assert.deepEqual(calls, ["/a/pi"], "directories after the match are not probed");
});

test("PATH precedence survives a miss before the match", async () => {
	const calls = [];
	const found = await findOnPath(
		"pi",
		"/a:/b:/c",
		async (candidate) => {
			calls.push(candidate);
			return candidate === "/b/pi";
		},
		"darwin",
	);
	assert.equal(found, "/b/pi");
	assert.deepEqual(calls, ["/a/pi", "/b/pi"]);
});

test("overlapping cold resolves share one probe", async () => {
	let shellCalls = 0;
	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	const resolver = new PiExecutableResolver({
		env: { PATH: "" },
		platform: "darwin",
		exists: async (candidate) => candidate === "/usr/local/bin/pi",
		runShell: async () => {
			shellCalls += 1;
			await gate;
			return "/usr/local/bin/pi";
		},
	});

	const first = resolver.resolve("");
	const second = resolver.resolve("");
	release();
	assert.deepEqual(await Promise.all([first, second]), ["/usr/local/bin/pi", "/usr/local/bin/pi"]);
	assert.equal(shellCalls, 1);
});

test("a probe that lands after invalidate is not cached", async () => {
	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	let shellCalls = 0;
	const resolver = new PiExecutableResolver({
		env: { PATH: "" },
		platform: "darwin",
		exists: async (candidate) => candidate === "/usr/local/bin/pi" || candidate === "/other/pi",
		runShell: async () => {
			shellCalls += 1;
			await gate;
			return "/usr/local/bin/pi";
		},
	});

	const stale = resolver.resolve("");
	resolver.invalidate();
	release();
	assert.equal(await stale, "/usr/local/bin/pi");

	assert.equal(await resolver.resolve("/other/pi"), "/other/pi", "the stale result must not win");
	assert.equal(shellCalls, 1);
});

test("default resolution prefers pi-bolt on PATH and in standard installer directories over pi", async () => {
	const resolverPath = new PiExecutableResolver({
		env: { PATH: "/opt/bin" },
		platform: "darwin",
		homeDir: "/Users/dev",
		exists: existsSet(new Set(["/opt/bin/pi-bolt", "/opt/bin/pi"])),
		runShell: async () => "",
	});
	assert.equal(await resolverPath.resolve(""), "/opt/bin/pi-bolt");

	const resolverStdPosix = new PiExecutableResolver({
		env: { PATH: "/usr/local/bin" },
		platform: "darwin",
		homeDir: "/Users/dev",
		exists: existsSet(new Set(["/Users/dev/.local/bin/pi-bolt", "/usr/local/bin/pi"])),
		runShell: async () => "",
	});
	assert.equal(await resolverStdPosix.resolve(""), "/Users/dev/.local/bin/pi-bolt");

	const resolverStdWin = new PiExecutableResolver({
		env: { PATH: "C:\\Tools" },
		platform: "win32",
		homeDir: "C:\\Users\\dev",
		exists: existsSet(new Set(["C:\\Users\\dev\\.pi-bolt\\pi-bolt-win32-x64\\pi-bolt.exe", "C:\\Tools\\pi.cmd"])),
		runShell: async () => "",
	});
	assert.equal(await resolverStdWin.resolve(""), "C:\\Users\\dev\\.pi-bolt\\pi-bolt-win32-x64\\pi-bolt.exe");
});

test("strict overrides respect pi.executablePath > sidekick.executable and never fall back", async () => {
	const resolver = new PiExecutableResolver({
		env: { PATH: "/opt/bin" },
		platform: "darwin",
		homeDir: "/Users/dev",
		exists: existsSet(new Set(["/opt/bin/pi-bolt", "/opt/bin/pi", "/Users/dev/custom/pi-bolt"])),
		runShell: async () => "",
	});

	assert.equal(await resolver.resolve("", "pi"), "/opt/bin/pi");
	assert.equal(await resolver.resolve("~/custom/pi-bolt", "pi"), "/Users/dev/custom/pi-bolt");

	await assert.rejects(() => resolver.resolve("/missing/pi"), (error) => {
		assert.ok(error instanceof PiExecutableNotFoundError);
		assert.match(error.message, /pi\.executablePath/);
		return true;
	});

	const noBolt = new PiExecutableResolver({
		env: { PATH: "/opt/bin" },
		platform: "darwin",
		homeDir: "/Users/dev",
		exists: existsSet(new Set(["/opt/bin/pi"])),
		runShell: async () => "",
	});
	await assert.rejects(() => noBolt.resolve("", "pi-bolt"), (error) => {
		assert.ok(error instanceof PiExecutableNotFoundError);
		assert.match(error.message, /sidekick\.executable/);
		assert.match(error.message, /pi-bolt/);
		return true;
	});
});

test("defaultDeps().runShell extracts stdout instead of stringifying the execFile result object", async () => {
	const deps = defaultDeps();
	const out = await deps.runShell(process.execPath, ["-e", "process.stdout.write('/bin/pi-bolt\\n')"]);
	assert.equal(out.trim(), "/bin/pi-bolt");
});
