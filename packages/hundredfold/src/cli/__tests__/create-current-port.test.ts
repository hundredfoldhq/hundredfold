import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const createInstance = vi.hoisted(() => vi.fn());
vi.mock("../../instances/create.js", () => ({ createInstance }));

import { runCreate } from "../create.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-create-port-")); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

// The current port is what finds the Tailscale mapping to copy, and `create` is often the first command to need the registry.
it("creates from the default instance's own port when nothing is registered yet", async () => {
  const home = path.join(root, ".hundredfold");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "config.yaml"), "gateway:\n  port: 18370\n");
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("HUNDREDFOLD_HOME", home);
  vi.stubEnv("HUNDREDFOLD_INSTANCES_REGISTRY", path.join(root, "instances.json"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  createInstance.mockResolvedValue({ instance: { name: "hundredfold-work", port: 7780, home: `${home}-work` } });

  await runCreate("work", 7780);

  expect(createInstance).toHaveBeenCalledWith(expect.objectContaining({ currentPort: 18370 }), expect.anything());
});
