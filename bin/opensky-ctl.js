#!/usr/bin/env node
const { runCli } = require("../app/control/cli");

runCli(process.argv.slice(2)).then((code) =>
  process.stdout.write("", () => process.exit(code)),
);
