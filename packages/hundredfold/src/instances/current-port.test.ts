import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureDefaultInstance, loadInstances, saveInstances, type InstanceInput } from "./directory.js";
import { readProcessIdentity } from "../gateway/recorded-process.js";

const DEAD_PID = 2 ** 30;
let root: string;
let home: string;
let options: { registryPath: string; legacyRegistryPath: string };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-current-port-")));
  home = path.join(root, ".hundredfold-work");
  fs.mkdirSync(home);
  options = { registryPath: path.join(root, "instances.json"), legacyRegistryPath: path.join(root, "missing.json") };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function register(entry: Partial<InstanceInput> = {}): void {
  saveInstances([{ id: "work", name: "hundredfold-work", port: 7801, home, createdAt: "2026-01-01T00:00:00.000Z", ...entry }], options);
}
function configure(yaml: string, at = home): void {
  fs.writeFileSync(path.join(at, "config.yaml"), yaml);
}
function recordGateway(record: { port: number; pid: number; home?: string; identities?: Record<string, string> }): void {
  fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ secret: "s", home, ...record }));
}
const loadedPort = () => loadInstances(options)[0].port;
const storedPort = () => JSON.parse(fs.readFileSync(options.registryPath, "utf8")).instances[0].port;

describe("the port of a registered instance", () => {
  it("follows gateway.port and corrects the stored entry", () => {
    register();
    configure("gateway:\n  port: 7900\n");
    expect(loadedPort()).toBe(7900);
    expect(storedPort()).toBe(7900);

    configure("gateway:\n  port: 7901\n");
    expect(loadedPort()).toBe(7901);
    expect(storedPort()).toBe(7901);
  });

  it("is still right when the registry cannot be written", () => {
    register();
    configure("gateway:\n  port: 7900\n");
    const write = vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("EROFS"); });
    expect(loadedPort()).toBe(7900);
    expect(write).toHaveBeenCalledOnce();
    expect(storedPort()).toBe(7801);
  });

  it("still reports a registry that cannot be written when an entry has to be upgraded", () => {
    fs.writeFileSync(options.registryPath, JSON.stringify([{ name: "hundredfold-work", port: 7801, home, createdAt: "2026-01-01T00:00:00.000Z" }]));
    vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("EROFS"); });
    expect(() => loadInstances(options)).toThrow("EROFS");
  });

  it("stays where a running gateway is serving until that gateway stops", () => {
    register();
    configure("gateway:\n  port: 7900\n");
    recordGateway({ port: 7850, pid: process.pid });
    expect(loadedPort()).toBe(7850);

    recordGateway({ port: 7850, pid: DEAD_PID });
    expect(loadedPort()).toBe(7900);
  });

  it.skipIf(process.platform === "win32")("takes the record's port only while its pid is still the process recorded", () => {
    register();
    configure("gateway:\n  port: 7900\n");
    recordGateway({ port: 7850, pid: process.pid, identities: { [process.pid]: readProcessIdentity(process.pid)! } });
    expect(loadedPort()).toBe(7850);

    recordGateway({ port: 7850, pid: process.pid, identities: { [process.pid]: "an earlier boot" } });
    expect(loadedPort()).toBe(7900);
  });

  it("ignores a gateway record copied from another home", () => {
    register();
    configure("gateway:\n  port: 7900\n");
    recordGateway({ port: 7850, pid: process.pid, home: path.join(root, ".hundredfold") });
    expect(loadedPort()).toBe(7900);
  });

  it.each([
    ["no config.yaml", undefined],
    ["a config.yaml that does not parse", "gateway: [unterminated\n"],
    ["no recorded port", "gateway: {}\n"],
    ["a port no gateway can use", "gateway:\n  port: 70000\n"],
  ])("keeps the stored port for a home with %s", (_case, yaml) => {
    register();
    if (yaml !== undefined) configure(yaml);
    expect(loadedPort()).toBe(7801);
  });

  it("forgets addresses learned on the port it left, and keeps one on a proxy's own port", () => {
    register({ accessUrls: { local: "http://127.0.0.1:7801", remote: "https://work.example.com" } });
    configure("gateway:\n  port: 7900\n");
    expect(loadInstances(options)[0].accessUrls).toEqual({ remote: "https://work.example.com" });

    register({ accessUrls: { local: "http://127.0.0.1:7801" } });
    expect(loadInstances(options)[0].accessUrls).toBeUndefined();
  });

  it("is right for the default instance from the first time it is listed", () => {
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    vi.stubEnv("HUNDREDFOLD_INSTANCES_REGISTRY", options.registryPath);
    fs.mkdirSync(path.join(root, ".hundredfold"));
    configure("gateway:\n  port: 18370\n", path.join(root, ".hundredfold"));

    ensureDefaultInstance();
    expect(loadInstances(options)).toEqual([expect.objectContaining({ name: "hundredfold", port: 18370 })]);
    expect(storedPort()).toBe(18370);
  });
});
