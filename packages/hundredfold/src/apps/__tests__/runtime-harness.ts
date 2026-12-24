import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HundredfoldConfig } from "../../shared/types.js";
import type { HostGateway } from "../host/gateway-link.js";
import { decidedAppLists } from "../config.js";
import type { Caller } from "../protocol.js";
import { AppRuntime, type AppRuntimeOptions } from "../runtime.js";
import { buildWorkerEntry } from "./worker-entry.js";

const workerEntry = await buildWorkerEntry();

/** An apps runtime over a temporary folder, with real workers. */
export function runtimeHarness(options: Partial<AppRuntimeOptions> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-app-runtime-"));
  const appsDir = path.join(root, "apps");
  fs.mkdirSync(appsDir);
  const config: Pick<HundredfoldConfig, "apps"> = { apps: { enabled: [] } };
  const events: Array<{ event: string; payload: unknown }> = [];
  const notices: Array<{ appId: string; message: string; level: string }> = [];
  const hostGateway: HostGateway = {
    spawnSession: async () => ({ ok: false, error: "no engine here" }) as never,
    emitNotice: (appId, message, level) => void notices.push({ appId, message, level }),
    sendConnectorMessage: async () => ({ ok: true }),
  };
  const make = (more: Partial<AppRuntimeOptions>) => new AppRuntime({
    getConfig: () => config,
    emit: (event, payload) => void events.push({ event, payload }),
    hostGateway,
    workerEntry,
    appsDir,
    dataDir: path.join(root, "data"),
    moduleDir: path.join(root, "modules"),
    watch: false,
    ...options,
    ...more,
  });
  let runtime = make({});

  return {
    get runtime() {
      return runtime;
    },
    /** Stop the runtime and start a new one over the same folders, as a gateway restart does. */
    async restart(more: Partial<AppRuntimeOptions> = {}): Promise<void> {
      await runtime.stop();
      runtime = make(more);
      await runtime.start();
    },
    root,
    appsDir,
    events,
    notices,
    config,
    /** Write an app's files; a new app is enabled. */
    put(id: string, files: Record<string, string>): void {
      for (const [name, text] of Object.entries(files)) {
        const file = path.join(appsDir, id, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
      config.apps = decidedAppLists(config.apps, id, true);
    },
    async call(id: string, fn: string, input: unknown = {}, caller: Caller = { kind: "http" }): Promise<any> {
      return JSON.parse(await runtime.call(id, fn, input, caller));
    },
    async close(): Promise<void> {
      await runtime.stop();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export async function until(done: () => boolean, withinMs = 10_000): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
