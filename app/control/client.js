const net = require("node:net");
const { encode, createParser, EXIT, exitFor } = require("./protocol");
const { socketPath } = require("./socket-path");

function connectControl({ env = process.env, timeoutMs = 5000 } = {}) {
  const file = socketPath(env);
  return new Promise((resolve, reject) => {
    const socket = net.connect(file);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(unavailable());
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.pause();
      resolve(socket);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      reject(unavailable());
    });
  });
}

function unavailable() {
  const error = Error(
    "Opensky is not running, or the control socket is off. Start the app with the control socket enabled.",
  );
  error.code = "unavailable";
  error.exitCode = EXIT.unavailable;
  return error;
}

async function requestControl(request, options = {}) {
  const { env = process.env, timeoutMs = 0, onEvent, signal } = options;
  const socket = await connectControl({ env });
  socket.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      fn(value);
    };
    const fail = (code, message) => {
      const error = Error(message);
      error.code = code;
      error.exitCode = exitFor(code);
      finish(reject, error);
    };
    const onAbort = () => fail("cancelled", "The request was cancelled.");
    const timer =
      timeoutMs > 0
        ? setTimeout(() => fail("timeout", "The request timed out."), timeoutMs)
        : null;
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const parse = createParser(
      (event) => {
        onEvent?.(event);
        if (event.event === "done") finish(resolve, event);
        else if (event.event === "error")
          fail(event.code || "failed", event.message || "The request failed.");
        else if (event.event === "status" && request.op !== "run")
          finish(resolve, event);
      },
      (error) => fail("failed", error.message),
    );
    socket.on("data", parse);
    socket.on("error", () => fail("unavailable", unavailable().message));
    socket.on("end", () => {
      if (!settled)
        fail("failed", "The control socket closed before a result.");
    });
    socket.resume();
    socket.write(encode(request));
  });
}

module.exports = { connectControl, requestControl, unavailable };
