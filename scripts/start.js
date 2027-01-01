const { spawn } = require("node:child_process");
const { usesX11Overlay } = require("../app/gnome");
// Windows needs its screen helper built first. That takes about a second, once.
require("./windows-helper").build();
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const args = process.argv.slice(2);
const appPath = args[0] && !args[0].startsWith("-") ? args.shift() : ".";
const child = spawn(
  require("electron"),
  [
    // Pass this here so the app doesn't have to relaunch and leave the terminal.
    ...(usesX11Overlay(env, process.platform) ? ["--ozone-platform=x11"] : []),
    appPath,
    ...args,
  ],
  {
    env,
    stdio: "inherit",
  },
);
child.on("exit", (code) => (process.exitCode = code ?? 1));
