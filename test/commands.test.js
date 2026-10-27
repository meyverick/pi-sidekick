const test = require("node:test");
const assert = require("node:assert/strict");

const { removeArgs, sessionArgs, updateArgs } = require("../dist/pi/commands.js");
const {
	findOnPath,
	PiExecutableNotFoundError,
	PiExecutableResolver,
	runPi,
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
		exists: existsSet(new Set(["/usr/local/bin/pi"])),
		runShell: async (file, args) => {
			shellCalls += 1;
			assert.equal(file, "/bin/zsh");
			assert.deepEqual(args, ["-lic", "command -v pi"]);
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

test("a failed resolution is not cached", async () => {
	const available = new Set();
	const resolver = new PiExecutableResolver({
		env: { PATH: "/opt/bin" },
		platform: "darwin",
		exists: async (candidate) => available.has(candidate),
		runShell: async () => "",
	});

	await assert.rejects(() => resolver.resolve(""));
	available.add("/opt/bin/pi");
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
	assert.equal(await runPi("/bin/sh", ["-c", "printf done"]), "done");
	await assert.rejects(
		() => runPi("/bin/sh", ["-c", "printf 'boom: bad source' >&2; exit 3"]),
		(error) => {
			assert.equal(error.message, "boom: bad source");
			return true;
		},
	);
});
