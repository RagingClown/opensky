// Same-user check for a Unix socket. Filesystem permissions are the first
// line; this rejects a connection if the kernel reports another uid.
function socketFd(socket) {
  const handle = socket && socket._handle;
  if (!handle) return null;
  if (typeof handle.fd === "number" && handle.fd >= 0) return handle.fd;
  return null;
}

let linuxApi;
function linuxPeer(
  fd,
  ffi = linuxApi === undefined ? (linuxApi = tryKoffi()) : linuxApi,
) {
  if (!ffi || fd == null) return null;
  const cred = {};
  const len = [12];
  // SOL_SOCKET = 1, SO_PEERCRED = 17 on Linux.
  if (ffi.getsockopt(fd, 1, 17, cred, len) !== 0) return null;
  return { pid: cred.pid, uid: cred.uid, gid: cred.gid };
}

function tryKoffi() {
  try {
    const koffi = require("koffi");
    koffi.struct("opensky_ucred", {
      pid: "int",
      uid: "uint32",
      gid: "uint32",
    });
    const libc = koffi.load("libc.so.6");
    return {
      getsockopt: libc.func(
        "int getsockopt(int sockfd, int level, int optname, _Out_ opensky_ucred *optval, _Inout_ uint32 *optlen)",
      ),
    };
  } catch {
    return null;
  }
}

function peerCredentials(socket, platform = process.platform) {
  if (platform !== "linux") return null;
  return linuxPeer(socketFd(socket));
}

function sameUser(
  socket,
  uid = process.getuid?.(),
  platform = process.platform,
) {
  if (typeof uid !== "number") return true;
  const peer = peerCredentials(socket, platform);
  // If the kernel or libc check is unavailable, the 0600 socket remains the
  // access control. A reported uid must still match.
  if (!peer) return true;
  return peer.uid === uid;
}

module.exports = { socketFd, peerCredentials, sameUser, linuxPeer };
