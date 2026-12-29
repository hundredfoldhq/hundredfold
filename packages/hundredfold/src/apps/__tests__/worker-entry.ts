import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * The package build compiles the worker entry; a test builds it from source, so its workers are real ones. It lands
 * under the run's temp directory, which the run's teardown removes.
 */
export async function buildWorkerEntry(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-app-worker-"));
  const outfile = path.join(dir, "entry.mjs");
  await build({ entryPoints: [fileURLToPath(new URL("../worker/entry.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", target: "node22", outfile, logLevel: "silent" });
  return outfile;
}
