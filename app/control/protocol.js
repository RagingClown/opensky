// Newline-delimited JSON for the local control socket. One request per
// connection, then events until done or error. No screenshots or typed
// secrets belong in these messages beyond the task text the caller sent.
const MAX_LINE = 64 * 1024;
const MAX_TASK = 4000;
const PROTOCOL = 1;

const EXIT = {
  ok: 0,
  error: 1,
  usage: 2,
  unavailable: 3,
  busy: 4,
  timeout: 5,
  cancelled: 6,
  notReady: 7,
};

const CODES = new Set([
  "unavailable",
  "busy",
  "timeout",
  "cancelled",
  "not_ready",
  "not_configured",
  "denied",
  "invalid",
  "failed",
  "paused",
]);

function exitFor(code) {
  if (code === "busy") return EXIT.busy;
  if (code === "timeout") return EXIT.timeout;
  if (code === "cancelled") return EXIT.cancelled;
  if (code === "not_ready" || code === "not_configured") return EXIT.notReady;
  if (code === "unavailable") return EXIT.unavailable;
  return EXIT.error;
}

function encode(message) {
  return JSON.stringify(message) + "\n";
}

function parseLine(line) {
  if (typeof line !== "string") throw Error("Invalid control message.");
  if (Buffer.byteLength(line, "utf8") > MAX_LINE)
    throw Error("Control message is too large.");
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    throw Error("Control message is not JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Control message must be an object.");
  return value;
}

function readRequest(value) {
  const op = value.op;
  if (op === "status" || op === "stop") return { op };
  if (op !== "run") throw Error("Unknown control command.");
  if (typeof value.task !== "string") throw Error("A task needs text.");
  const task = value.task.trim();
  if (!task) throw Error("A task needs text.");
  if (task.length > MAX_TASK) throw Error("That task is too long.");
  return { op, task };
}

function createParser(onMessage, onError) {
  let buffer = "";
  return (chunk) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer, "utf8") > MAX_LINE * 2) {
      buffer = "";
      onError(Error("Control message is too large."));
      return;
    }
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (!line.trim()) continue;
      try {
        onMessage(parseLine(line));
      } catch (error) {
        onError(error);
        return;
      }
    }
  };
}

function progressEvent(text) {
  return { event: "progress", text: String(text || "") };
}

function statusEvent(state) {
  return {
    event: "status",
    busy: !!state.busy,
    reviewing: !!state.reviewing,
    ready: !!state.ready,
    enabled: state.enabled !== false,
    task: state.task || null,
  };
}

function doneEvent(kind, text) {
  return {
    event: "done",
    kind: kind || "done",
    text: text == null ? "" : String(text),
  };
}

function errorEvent(code, message) {
  return {
    event: "error",
    code: CODES.has(code) ? code : "failed",
    message: String(message || "The request failed."),
  };
}

function resultText(data) {
  if (data == null) return "";
  if (typeof data === "string") return data;
  if (typeof data === "object")
    return [data.title, data.text].filter(Boolean).join("\n");
  return String(data);
}

function finishedKind(kind) {
  return ["done", "reply", "note"].includes(kind);
}

module.exports = {
  MAX_LINE,
  MAX_TASK,
  PROTOCOL,
  EXIT,
  exitFor,
  encode,
  parseLine,
  readRequest,
  createParser,
  progressEvent,
  statusEvent,
  doneEvent,
  errorEvent,
  resultText,
  finishedKind,
};
