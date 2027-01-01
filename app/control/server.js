const fs = require("node:fs");
const net = require("node:net");
const { encode, createParser, readRequest, errorEvent } = require("./protocol");
const {
  socketPath,
  ensureSocketDir,
  restrictSocket,
  removeSocket,
} = require("./socket-path");
const { sameUser } = require("./peer");

function listenControl({
  env = process.env,
  handlers,
  checkPeer = sameUser,
} = {}) {
  if (!handlers) throw Error("Control handlers are required.");
  const file = socketPath(env);
  ensureSocketDir(env);
  removeSocket(file);

  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    if (!checkPeer(socket)) {
      socket.end(
        encode(
          errorEvent("denied", "The control socket refused this connection."),
        ),
      );
      return;
    }
    let used = false;
    const send = (message) => {
      if (!socket.destroyed) socket.write(encode(message));
    };
    const fail = (code, message) => {
      send(errorEvent(code, message));
      socket.end();
    };
    const parse = createParser(
      (value) => {
        if (used)
          return fail("invalid", "Send one command on each connection.");
        used = true;
        let request;
        try {
          request = readRequest(value);
        } catch (error) {
          return fail("invalid", error.message);
        }
        Promise.resolve(handlers(request, send, socket)).catch((error) => {
          fail("failed", error.message);
        });
      },
      (error) => fail("invalid", error.message),
    );
    socket.on("data", parse);
    socket.on("error", () => {});
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(file, () => {
      try {
        restrictSocket(file);
        const mode = fs.statSync(file).mode & 0o777;
        if (mode !== 0o600)
          throw Error("The control socket is not owner-only.");
      } catch (error) {
        server.close();
        reject(error);
        return;
      }
      resolve({
        path: file,
        close() {
          for (const socket of sockets) socket.destroy();
          return new Promise((done) => {
            server.close(() => {
              removeSocket(file);
              done();
            });
          });
        },
      });
    });
  });
}

module.exports = { listenControl };
