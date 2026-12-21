import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    appWorkerEntry: string;
  }
}

/** The package build compiles the worker entry; the tests build it once, so their workers are real ones. */
export default async function setup(project: TestProject): Promise<() => void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-app-worker-"));
  const outfile = path.join(dir, "entry.mjs");
  await build({ entryPoints: [fileURLToPath(new URL("../worker/entry.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", target: "node22", outfile, logLevel: "silent" });
  project.provide("appWorkerEntry", outfile);
  return () => fs.rmSync(dir, { recursive: true, force: true });
}
