const { requestControl } = require("./client");
const { EXIT, exitFor } = require("./protocol");

const USAGE = `Usage:
  opensky-ctl run <task> [--json] [--timeout N]
  opensky-ctl status [--json]
  opensky-ctl stop [--json]
  opensky-ctl cancel [--json]

Talks to the running Opensky desktop app over a local Unix socket.
The socket is off unless you enable it in Settings or start the app
with --control-socket.`;

function parseArgs(argv) {
  const args = [...argv];
  const flags = { json: false, timeout: 300 };
  const rest = [];
  while (args.length) {
    const arg = args.shift();
    if (arg === "--json") flags.json = true;
    else if (arg === "--timeout") {
      const value = args.shift();
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds < 0)
        throw usage("Timeout must be a number of seconds.");
      flags.timeout = seconds;
    } else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg.startsWith("-")) throw usage("Unknown option: " + arg);
    else rest.push(arg);
  }
  const command = rest.shift();
  if (flags.help || !command) return { command: "help", flags, task: "" };
  if (command === "cancel") return { command: "stop", flags, task: "" };
  if (!["run", "status", "stop"].includes(command))
    throw usage("Unknown command: " + command);
  if (command === "run") {
    const task = rest.join(" ").trim();
    if (!task) throw usage("run needs a task.");
    return { command, flags, task };
  }
  if (rest.length) throw usage(command + " takes no task text.");
  return { command, flags, task: "" };
}

function usage(message) {
  const error = Error(message);
  error.exitCode = EXIT.usage;
  return error;
}

function writeEvent(stream, event, json) {
  if (json) {
    stream.write(JSON.stringify(event) + "\n");
    return;
  }
  if (event.event === "progress" && event.text) stream.write(event.text + "\n");
  else if (event.event === "status") {
    const state = event.busy ? "busy" : "idle";
    stream.write(
      [
        "state: " + state,
        "ready: " + (event.ready ? "yes" : "no"),
        event.reviewing ? "waiting for approval" : "",
        event.task ? "task: " + event.task : "",
      ]
        .filter(Boolean)
        .join("\n") + "\n",
    );
  } else if (event.event === "done" && event.text)
    stream.write(event.text + "\n");
}

async function runCli(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const env = io.env || process.env;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    stderr.write(error.message + "\n" + USAGE + "\n");
    return error.exitCode || EXIT.usage;
  }
  if (parsed.command === "help") {
    stdout.write(USAGE + "\n");
    return parsed.flags.help ? EXIT.ok : EXIT.usage;
  }
  const request =
    parsed.command === "run"
      ? { op: "run", task: parsed.task }
      : { op: parsed.command };
  const timeoutMs =
    parsed.command === "run" && parsed.flags.timeout > 0
      ? parsed.flags.timeout * 1000
      : 0;
  const controller = parsed.command === "run" ? new AbortController() : null;
  let timedOut = false;
  try {
    const result = await requestControl(request, {
      env,
      timeoutMs,
      signal: controller?.signal,
      onEvent: (event) => {
        if (event.event === "error") return;
        if (parsed.command === "run" || event.event !== "done")
          writeEvent(stdout, event, parsed.flags.json);
      },
    });
    if (
      result.event === "done" &&
      !["done", "reply", "note"].includes(result.kind)
    )
      return EXIT.error;
    return EXIT.ok;
  } catch (error) {
    if (error.code === "timeout") {
      timedOut = true;
      try {
        await requestControl({ op: "stop" }, { env, timeoutMs: 5000 });
      } catch {
        // The timeout is already the result the caller needs.
      }
    }
    const event = {
      event: "error",
      code: error.code || "failed",
      message: error.message,
    };
    if (parsed.flags.json) stdout.write(JSON.stringify(event) + "\n");
    else stderr.write(error.message + "\n");
    if (timedOut) return EXIT.timeout;
    return error.exitCode ?? exitFor(error.code);
  }
}

module.exports = { parseArgs, runCli, USAGE };
