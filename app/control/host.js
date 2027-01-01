// Wires the control socket to the running desktop app. The host object is
// supplied by main.js so this file can be tested without Electron.
const { listenControl } = require("./server");
const {
  progressEvent,
  statusEvent,
  doneEvent,
  errorEvent,
  resultText,
  finishedKind,
} = require("./protocol");

function createControlHost(app) {
  let server = null;
  let job = null;

  const snapshot = () => ({
    busy: app.isBusy() || !!job,
    reviewing: app.isReviewing(),
    ready: app.isReady(),
    enabled: true,
    task: job?.task || app.currentTask() || null,
  });

  function emit(message) {
    job?.send(message);
  }

  function finish(kind, data) {
    if (!job) return;
    const current = job;
    job = null;
    const text = resultText(data);
    if (finishedKind(kind)) current.send(doneEvent(kind, text));
    else
      current.send(
        errorEvent(
          kind === "paused" || kind === "notice" ? "paused" : "failed",
          text || "The task did not finish.",
        ),
      );
    current.socket.end();
  }

  function fail(code, message) {
    if (!job) return;
    const current = job;
    job = null;
    current.send(errorEvent(code, message));
    current.socket.end();
  }

  async function handle(request, send, socket) {
    if (request.op === "status") {
      send(statusEvent(snapshot()));
      socket.end();
      return;
    }
    if (request.op === "stop") {
      if (job || app.isBusy()) app.stopTask();
      send(statusEvent({ ...snapshot(), busy: false, task: null }));
      socket.end();
      return;
    }
    if (!app.isReady()) {
      send(errorEvent("not_ready", "Finish setup in Opensky first."));
      socket.end();
      return;
    }
    if (job || app.isBusy()) {
      send(errorEvent("busy", "Opensky is busy with another task."));
      socket.end();
      return;
    }
    job = { task: request.task, send, socket };
    send({ event: "accepted" });
    socket.on("close", () => {
      if (job?.socket === socket) {
        job = null;
        app.stopTask();
      }
    });
    try {
      await app.runTask(request.task);
      if (job?.socket === socket && !app.isBusy() && !app.isReviewing()) {
        const text = app.lastResult?.() || "";
        finish("done", text);
      }
    } catch (error) {
      fail("failed", error.message);
    }
  }

  return {
    emitProgress(text) {
      if (job && text) emit(progressEvent(text));
    },
    noteEnd(kind, data) {
      finish(kind, data);
    },
    noteStop(message) {
      if (job) fail("cancelled", message || "Stopped.");
    },
    noteNotConfigured() {
      fail(
        "not_configured",
        "Choose a connection in Settings before sending a task.",
      );
    },
    active: () => !!job,
    async start() {
      if (server) return server;
      server = await listenControl({ handlers: handle, env: app.env });
      return server;
    },
    async stop() {
      const current = server;
      server = null;
      fail("cancelled", "The control socket closed.");
      if (current) await current.close();
    },
    path: () => server?.path || null,
  };
}

module.exports = { createControlHost };
