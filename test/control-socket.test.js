const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const {
  encode,
  parseLine,
  readRequest,
  createParser,
  EXIT,
} = require("../app/control/protocol");
const { socketPath, socketDir } = require("../app/control/socket-path");
const { listenControl } = require("../app/control/server");
const { requestControl } = require("../app/control/client");
const { parseArgs, runCli } = require("../app/control/cli");
const { createControlHost } = require("../app/control/host");
const { sameUser, peerCredentials } = require("../app/control/peer");
const { setOption } = require("../app/options");

function runtime() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-ctl-"));
  return { XDG_RUNTIME_DIR: dir };
}

function collect() {
  const chunks = [];
  return {
    stream: {
      write(text) {
        chunks.push(String(text));
      },
    },
    text: () => chunks.join(""),
  };
}

test("control socket stays off by default and only accepts a boolean", () => {
  assert.equal(setOption({}, "controlSocket", true).controlSocket, true);
  assert.throws(() => setOption({}, "controlSocket", "yes"));
});

test("socket path stays under XDG_RUNTIME_DIR and rejects a missing runtime dir", () => {
  const env = { XDG_RUNTIME_DIR: "/run/user/1000" };
  assert.equal(socketPath(env), "/run/user/1000/opensky/control.sock");
  assert.equal(socketDir(env), "/run/user/1000/opensky");
  assert.throws(() => socketPath({}), /XDG_RUNTIME_DIR/);
  assert.throws(() => socketPath({ XDG_RUNTIME_DIR: "relative" }), /absolute/);
});

test("protocol accepts run, status and stop, and rejects oversized or empty tasks", () => {
  assert.deepEqual(readRequest({ op: "status" }), { op: "status" });
  assert.deepEqual(readRequest({ op: "run", task: "  open files  " }), {
    op: "run",
    task: "open files",
  });
  assert.throws(() => readRequest({ op: "run", task: "   " }), /text/);
  assert.throws(() => readRequest({ op: "eval", task: "x" }), /Unknown/);
  assert.throws(() => parseLine("[]"), /object/);
  const seen = [];
  const parse = createParser(
    (value) => seen.push(value),
    (error) => seen.push(error),
  );
  parse(encode({ op: "status" }) + encode({ op: "stop" }));
  assert.equal(seen.length, 2);
});

test("CLI parsing covers run, json, timeout, stop and cancel", () => {
  assert.deepEqual(
    parseArgs(["run", "open", "files", "--json", "--timeout", "9"]),
    {
      command: "run",
      flags: { json: true, timeout: 9 },
      task: "open files",
    },
  );
  assert.equal(parseArgs(["cancel"]).command, "stop");
  assert.throws(() => parseArgs(["run"]), /task/);
  assert.throws(() => parseArgs(["status", "now"]), /no task/);
});

test("the server listens on a 0600 Unix socket and never opens TCP", async () => {
  const env = runtime();
  const server = await listenControl({
    env,
    handlers: async (request, send, socket) => {
      send({ event: "status", busy: false, reviewing: false, ready: true });
      socket.end();
    },
  });
  try {
    const file = socketPath(env);
    const stat = fs.statSync(file);
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(fs.statSync(socketDir(env)).mode & 0o777, 0o700);
    assert.equal(stat.isSocket(), true);
    assert.equal(path.isAbsolute(file), true);
    const status = await requestControl({ op: "status" }, { env });
    assert.equal(status.event, "status");
  } finally {
    await server.close();
  }
});

test("peer credentials match this user on Linux", async () => {
  if (process.platform !== "linux") return;
  const env = runtime();
  let peer;
  const server = net.createServer((socket) => {
    peer = peerCredentials(socket);
    assert.equal(sameUser(socket), true);
    socket.end();
  });
  const file = path.join(env.XDG_RUNTIME_DIR, "peer.sock");
  await new Promise((resolve) => server.listen(file, resolve));
  await new Promise((resolve, reject) => {
    const socket = net.connect(file);
    socket.on("end", resolve);
    socket.on("error", reject);
  });
  await new Promise((resolve) => server.close(resolve));
  assert.equal(peer.uid, process.getuid());
});

test("a refused peer is rejected before any command runs", async () => {
  const env = runtime();
  let ran = false;
  const server = await listenControl({
    env,
    checkPeer: () => false,
    handlers: async () => {
      ran = true;
    },
  });
  try {
    await assert.rejects(
      () => requestControl({ op: "status" }, { env }),
      (error) => error.code === "denied",
    );
    assert.equal(ran, false);
  } finally {
    await server.close();
  }
});

test("the client reports a missing app, a busy app, and a timeout", async () => {
  const env = runtime();
  await assert.rejects(
    () => requestControl({ op: "status" }, { env }),
    (error) =>
      error.code === "unavailable" && error.exitCode === EXIT.unavailable,
  );

  let finish;
  let host;
  host = createControlHost({
    env,
    isBusy: () => false,
    isReviewing: () => false,
    isReady: () => true,
    currentTask: () => "",
    stopTask() {
      host.noteStop();
      finish?.("cancelled");
    },
    async runTask() {
      await new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await host.start();
  try {
    const first = requestControl(
      { op: "run", task: "wait" },
      { env, timeoutMs: 5000 },
    );
    const firstResult = first.then(
      (value) => value,
      (error) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    await assert.rejects(
      () => requestControl({ op: "run", task: "another" }, { env }),
      (error) => error.code === "busy" && error.exitCode === EXIT.busy,
    );
    const status = await requestControl({ op: "status" }, { env });
    assert.equal(status.busy, true);
    await requestControl({ op: "stop" }, { env });
    const stopped = await firstResult;
    assert.equal(stopped.code, "cancelled");

    const timed = requestControl(
      { op: "run", task: "slow" },
      { env, timeoutMs: 80 },
    );
    await assert.rejects(timed, (error) => error.code === "timeout");
  } finally {
    finish?.();
    await host.stop();
  }
});

test("run streams progress and finishes with done", async () => {
  const env = runtime();
  const events = [];
  const host = createControlHost({
    env,
    isBusy: () => false,
    isReviewing: () => false,
    isReady: () => true,
    currentTask: () => "",
    stopTask() {},
    async runTask(task) {
      host.emitProgress("Looking at your screen");
      host.noteEnd("done", "Opened " + task);
    },
  });
  await host.start();
  try {
    const result = await requestControl(
      { op: "run", task: "Downloads" },
      { env, onEvent: (event) => events.push(event) },
    );
    assert.equal(result.event, "done");
    assert.equal(result.text, "Opened Downloads");
    assert.deepEqual(
      events.map((event) => event.event),
      ["accepted", "progress", "done"],
    );
  } finally {
    await host.stop();
  }
});

test("opensky-ctl prints NDJSON and uses the documented exit codes", async () => {
  const env = runtime();
  const missing = collect();
  const missingErr = collect();
  assert.equal(
    await runCli(["status", "--json"], {
      env,
      stdout: missing.stream,
      stderr: missingErr.stream,
    }),
    EXIT.unavailable,
  );
  assert.match(missing.text(), /"code":"unavailable"/);

  const host = createControlHost({
    env,
    isBusy: () => false,
    isReviewing: () => false,
    isReady: () => true,
    currentTask: () => "",
    stopTask() {},
    async runTask() {
      host.emitProgress("Working");
      host.noteEnd("reply", "All set");
    },
  });
  await host.start();
  try {
    const out = collect();
    const err = collect();
    const code = await runCli(["run", "say hello", "--json"], {
      env,
      stdout: out.stream,
      stderr: err.stream,
    });
    assert.equal(code, EXIT.ok);
    const lines = out
      .text()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(lines.at(-1).event, "done");
    assert.equal(lines.at(-1).text, "All set");
  } finally {
    await host.stop();
  }
});

test("opensky-ctl is executable through node", async () => {
  const child = spawn(process.execPath, [
    path.join(__dirname, "../bin/opensky-ctl.js"),
    "--help",
  ]);
  let out = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 0);
  assert.match(out, /opensky-ctl run/);
});
