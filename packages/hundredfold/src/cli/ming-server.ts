import { spawn } from "node:child_process";
import { constants } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHundredfoldHome } from "../shared/paths.js";
import { findPython } from "../voice/sidecar/bootstrap.js";

/** `ming_server.py` is in the voice folder, in src and in dist (the build copies it). */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "voice", "ming_server.py");

/** Run the Ming speech server in the foreground, and give back its exit code. It installs itself on its first run. */
export function runMingServer(opts: { host: string; port: string; dir?: string }): Promise<number> {
  const python = findPython();
  if (!python) {
    console.error("The Ming server needs Python 3.10 to 3.13, with venv and pip.");
    return Promise.resolve(1);
  }
  const dir = path.resolve(opts.dir ?? path.join(resolveHundredfoldHome(), "models", "ming"));
  const child = spawn(python.command, [SCRIPT, "--host", opts.host, "--port", opts.port, "--dir", dir], { stdio: "inherit" });
  // Ctrl-C reaches the server by itself, through the terminal; a service manager's stop only reaches this process.
  let stopping = false;
  const stop = () => {
    stopping = true;
    child.kill("SIGTERM");
  };
  process.once("SIGTERM", stop);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      process.off("SIGTERM", stop);
      // A server that was killed (out of memory, a crash) has failed, or a service manager would not start it again.
      resolve(signal ? (stopping && signal === "SIGTERM" ? 0 : 128 + constants.signals[signal]) : (code ?? 1));
    });
  });
}
