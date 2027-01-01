const fs = require("node:fs");
const path = require("node:path");

// The socket lives in the user's runtime directory, never on TCP.
function runtimeDir(env = process.env) {
  const runtime = env.XDG_RUNTIME_DIR;
  if (typeof runtime !== "string" || !runtime.trim())
    throw Error("XDG_RUNTIME_DIR is not set.");
  if (!path.isAbsolute(runtime))
    throw Error("XDG_RUNTIME_DIR must be an absolute path.");
  return runtime;
}

function socketDir(env = process.env) {
  return path.join(runtimeDir(env), "opensky");
}

function socketPath(env = process.env) {
  return path.join(socketDir(env), "control.sock");
}

function ensureSocketDir(env = process.env) {
  const dir = socketDir(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const stat = fs.statSync(dir);
  if (!stat.isDirectory())
    throw Error("The control socket folder is unusable.");
  if (typeof process.getuid === "function" && stat.uid !== process.getuid())
    throw Error("The control socket folder belongs to another user.");
  return dir;
}

function restrictSocket(file) {
  fs.chmodSync(file, 0o600);
}

function removeSocket(file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSocket() || stat.isFIFO() || stat.isFile()) fs.unlinkSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

module.exports = {
  runtimeDir,
  socketDir,
  socketPath,
  ensureSocketDir,
  restrictSocket,
  removeSocket,
};
