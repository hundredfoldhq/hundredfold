#!/usr/bin/env node
// Stands in for every engine CLI: records how it was started, then does just enough to let a turn end.
// Installed once per engine name by probe.mjs. It records into the fixed sandbox path, because a
// session's environment is filtered and could not carry one.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const RECORDS = "/tmp/off/records";
const FIXTURES = "/tmp/off/repo/packages/hundredfold/src/engines/__tests__/fixtures";
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const VERSIONS = {
  claude: "2.1.358 (Claude Code)", codex: "codex-cli 0.140.0", opencode: "1.19.0", pi: "0.60.0",
  grok: "grok 1.0.0", hermes: "Hermes Agent v0.10.0", agy: "1.0.0", muse: "muse 1.0.0",
};

const readStdin = (ms) => new Promise((resolve) => {
  let text = "";
  const done = () => resolve(text);
  const timer = setTimeout(done, ms);
  process.stdin.on("data", (chunk) => { text += chunk; });
  process.stdin.on("end", () => { clearTimeout(timer); done(); });
  process.stdin.on("error", () => {});
});

/** What the files named on the command line held while the engine could read them. */
function namedFiles() {
  const files = {};
  for (const word of args.flatMap((arg) => arg.split("=")).filter((arg) => arg.startsWith("/tmp/off/"))) {
    try {
      if (fs.statSync(word).isFile()) files[word] = fs.readFileSync(word, "utf8").slice(0, 200_000);
    } catch {
      // Not a file.
    }
  }
  return files;
}

function record(extra) {
  const file = path.join(RECORDS, `${Date.now()}-${process.pid}-${name}.json`);
  fs.writeFileSync(file, JSON.stringify({ name, argv: args, env: process.env, cwd: process.cwd(), ...extra }));
}

function handOver(fixture) {
  record({ files: namedFiles() });
  const child = spawn(process.execPath, [path.join(FIXTURES, fixture), ...args], { stdio: "inherit" });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 1));
}

if (args.length === 1 && /^(--version|-v|-V)$/.test(args[0])) {
  console.log(VERSIONS[name] ?? "1.0.0");
} else if (name === "opencode") {
  handOver("fake-opencode.mjs");
} else if (name === "muse") {
  handOver("fake-muse.mjs");
} else {
  const files = namedFiles();
  const stdin = await readStdin(2500);
  record({ files, stdin });
  process.exit(0);
}
