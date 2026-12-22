import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadInstances, saveInstances } from "./directory.js";
import { expectPosixMode } from "../shared/test-support/posix-mode.js";
import { OLD } from "../shared/legacy/names.js";
import {
  createInstance,
  normalizeWorkspaceName,
  resolveInstanceHome,
  waitForHealth,
} from "./create.js";

const scratch: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-create-instance-"));
  scratch.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("workspace naming", () => {
  it("derives a stable Hundredfold instance name and home suffix from a friendly name", () => {
    expect(normalizeWorkspaceName("John")).toEqual({
      displayName: "John",
      slug: "john",
      instanceName: "hundredfold-john",
      homeName: ".hundredfold-john",
    });
    expect(normalizeWorkspaceName("Acme Studio").instanceName).toBe("hundredfold-acme-studio");
  });

  it("reads a name typed with the old codename's prefix as the same workspace", () => {
    expect(normalizeWorkspaceName(`${OLD.codename}-john`).instanceName).toBe("hundredfold-john");
  });

  it("rejects empty, traversal, numeric-only, and reserved names", () => {
    for (const name of ["", "../other", "123", "hundredfold"]) {
      expect(() => normalizeWorkspaceName(name)).toThrow(/workspace name/i);
    }
  });

  it("resolves legacy and prefixed selectors through registered homes", () => {
    const instances = [{ id: "id", name: "hundredfold-john", displayName: "John", port: 7788, home: "/custom/john", createdAt: "now" }];
    // A registered home is returned verbatim, so it stays exactly as stored.
    expect(resolveInstanceHome("john", instances, "/home/operator")).toBe("/custom/john");
    expect(resolveInstanceHome("hundredfold-john", instances, "/home/operator")).toBe("/custom/john");
    // An unregistered selector is derived with path.join, which correctly yields
    // native separators — backslashes on Windows. Build the expectation the same
    // way rather than hard-coding a POSIX path.
    expect(resolveInstanceHome("newco", [], "/home/operator")).toBe(path.join("/home/operator", ".hundredfold-newco"));
  });
});

describe("workspace creation", () => {
  it("rejects secondary workspace creation in the single-instance Docker image", async () => {
    vi.stubEnv("HUNDREDFOLD_CONTAINER", "1");
    const root = tempDir();
    const execFile = vi.fn(async () => ({ stdout: "", stderr: "" }));

    await expect(createInstance({ name: "John", currentPort: 7777 }, {
      homeDir: root,
      registryPath: path.join(root, "instances.json"),
      legacyRegistryPath: path.join(root, "missing.json"),
      execFile,
      isPortAvailable: async () => true,
    })).rejects.toThrow(/Docker image supports one Hundredfold instance/i);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("sets up, configures, registers, starts, and provisions a fresh workspace", async () => {
    const root = tempDir();
    const registryPath = path.join(root, "host", "instances.json");
    const legacyRegistryPath = path.join(root, "missing.json");
    const calls: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const execFile = vi.fn(async (_file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
      calls.push({ args, env: options?.env });
      if (args[1] === "setup") {
        const home = options?.env?.HUNDREDFOLD_HOME as string;
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(path.join(home, "config.yaml"), "gateway:\n  port: 7777\nportal:\n  companyName: Hundredfold\n");
      }
      return { stdout: "", stderr: "" };
    });

    const result = await createInstance({
      name: "John",
      currentPort: 7777,
      gatewayHost: "0.0.0.0",
      authRequired: true,
    }, {
      homeDir: root,
      registryPath,
      legacyRegistryPath,
      cliEntry: "/package/dist/bin/hundredfold.js",
      execFile,
      isPortAvailable: async () => true,
      waitForHealth: async () => true,
      provisionAccess: async () => ({ status: "configured", url: "https://machine.example.ts.net:7778" }),
      now: () => new Date("2026-07-20T00:00:00.000Z"),
    });

    expect(result.instance).toMatchObject({
      name: "hundredfold-john",
      displayName: "John",
      port: 7778,
      home: path.join(root, ".hundredfold-john"),
      accessUrls: { remote: "https://machine.example.ts.net:7778" },
    });
    expect(result.warning).toBeUndefined();
    expect(calls.map((call) => call.args)).toEqual([
      ["/package/dist/bin/hundredfold.js", "setup"],
      ["/package/dist/bin/hundredfold.js", "start", "--daemon", "--no-wait"],
    ]);
    expect(calls[0].env).toMatchObject({
      HUNDREDFOLD_HOME: path.join(root, ".hundredfold-john"),
      HUNDREDFOLD_INSTANCE: "hundredfold-john",
      HUNDREDFOLD_SETUP_NAME: "John",
    });
    expect(fs.readFileSync(path.join(root, ".hundredfold-john", "config.yaml"), "utf8")).toContain("port: 7778");
    expect(fs.readFileSync(path.join(root, ".hundredfold-john", "config.yaml"), "utf8")).toContain("host: 0.0.0.0");
    expect(fs.readFileSync(path.join(root, ".hundredfold-john", "config.yaml"), "utf8")).toContain("authRequired: true");
    const gatewayPath = path.join(root, ".hundredfold-john", "gateway.json");
    const gateway = JSON.parse(fs.readFileSync(gatewayPath, "utf8")) as { token?: string };
    expect(gateway.token?.length).toBeGreaterThanOrEqual(32);
    expectPosixMode(fs.statSync(gatewayPath), 0o600);
    expect(loadInstances({ registryPath, legacyRegistryPath })).toHaveLength(1);
  });

  it("bootstraps the new workspace without the parent instance's gateway session", async () => {
    vi.stubEnv("HUNDREDFOLD_GATEWAY_URL", "http://127.0.0.1:7802");
    vi.stubEnv("HUNDREDFOLD_GATEWAY_TOKEN", "parent-token");
    vi.stubEnv("HUNDREDFOLD_SESSION_ID", "parent-session");
    vi.stubEnv("HUNDREDFOLD_SESSION_CAPABILITY", "parent-capability");
    const root = tempDir();
    const calls: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const execFile = vi.fn(async (_file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
      calls.push({ args, env: options?.env });
      if (args[1] === "setup") {
        const home = options?.env?.HUNDREDFOLD_HOME as string;
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(path.join(home, "config.yaml"), "gateway:\n  port: 7802\n");
      }
      return { stdout: "", stderr: "" };
    });

    await createInstance({ name: "John", currentPort: 7802 }, {
      homeDir: root,
      registryPath: path.join(root, "host", "instances.json"),
      legacyRegistryPath: path.join(root, "missing.json"),
      cliEntry: "/package/dist/bin/hundredfold.js",
      execFile,
      isPortAvailable: async () => true,
      waitForHealth: async () => true,
      provisionAccess: async () => ({ status: "not-detected" }),
    });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.env?.HUNDREDFOLD_GATEWAY_URL).toBeUndefined();
      expect(call.env?.HUNDREDFOLD_GATEWAY_TOKEN).toBeUndefined();
      expect(call.env?.HUNDREDFOLD_SESSION_ID).toBeUndefined();
      expect(call.env?.HUNDREDFOLD_SESSION_CAPABILITY).toBeUndefined();
      expect(call.env?.HUNDREDFOLD_HOME).toBe(path.join(root, ".hundredfold-john"));
      expect(call.env?.HUNDREDFOLD_INSTANCE).toBe("hundredfold-john");
    }
  });

  it("skips registered and occupied ports and removes a partial home when setup fails", async () => {
    const root = tempDir();
    const registryPath = path.join(root, "host", "instances.json");
    const legacyRegistryPath = path.join(root, "missing.json");
    saveInstances([{
      name: "hundredfold-main",
      port: 7777,
      home: path.join(root, ".hundredfold-main"),
      createdAt: "2026-01-01T00:00:00.000Z",
    }], { registryPath });
    const checked: number[] = [];
    const execFile = vi.fn(async (_file: string, _args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
      const home = options?.env?.HUNDREDFOLD_HOME as string;
      fs.mkdirSync(home, { recursive: true });
      throw new Error("setup failed");
    });

    await expect(createInstance({ name: "John", currentPort: 7777 }, {
      homeDir: root,
      registryPath,
      legacyRegistryPath,
      cliEntry: "/package/dist/bin/hundredfold.js",
      execFile,
      isPortAvailable: async (port) => { checked.push(port); return port !== 7778; },
      waitForHealth: async () => false,
      provisionAccess: async () => ({ status: "not-detected" }),
    })).rejects.toThrow("setup failed");

    expect(checked).toEqual([7778, 7779]);
    expect(fs.existsSync(path.join(root, ".hundredfold-john"))).toBe(false);
    expect(loadInstances({ registryPath, legacyRegistryPath })).toHaveLength(1);
  });
});

describe("waitForHealth", () => {
  it("probes a gateway that accepts and never answers one request at a time", async () => {
    let open = 0;
    let mostOpen = 0;
    const server = http.createServer((request) => {
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      request.once("close", () => { open -= 1; });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await expect(waitForHealth((server.address() as AddressInfo).port, "127.0.0.1", 1_500)).resolves.toBe(false);
      expect(mostOpen).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
