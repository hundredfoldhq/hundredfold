import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describePortHolder, executableName, formatPortHeldError, isGatewayCommandLine, type HolderProbes, type ListenerEvidence } from "../port-holder.js";
import type { Instance } from "../../instances/directory.js";

const PID = 4242;
const PORT = 7790;

describe("describePortHolder", () => {
  let home: string;

  beforeEach(() => {
    home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-holder-")));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  const instance = (): Instance => ({ id: "1", name: "work", port: PORT, home, createdAt: "2026-01-01T00:00:00.000Z" });
  const probes = (command: string, instances: Instance[] = []): HolderProbes => ({
    instances: () => instances,
    commandLine: () => command,
    processName: () => "python3",
  });
  const unknown: ListenerEvidence = { pid: PID, port: PORT, env: { status: "none" } };
  const inherited = (): ListenerEvidence => ({ ...unknown, env: { status: "found", hundredfoldHome: home, identity: home } });
  const record = (): void => fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ port: PORT, pid: PID, secret: "s", home }));

  it("calls a listener with no sign of a gateway another program", () => {
    expect(describePortHolder(unknown, probes("python3 -m http.server"))).toEqual({ kind: "program", pid: PID, command: "python3" });
  });

  it("does not say what it could not read", () => {
    const holder = describePortHolder(unknown, probes(""));
    expect(holder).toEqual({ kind: "unidentified", pid: PID });
    const message = formatPortHeldError(PORT, holder, "/c.yaml");
    expect(message).toContain("could not be read");
    expect(message).toContain("--take-port");
    expect(message).not.toContain("not by a hundredfold instance");
  });

  it.skipIf(process.platform === "win32")("names a node program by its executable, not by its main thread", () => {
    expect(executableName(process.pid)).toMatch(/^node/);
  });

  it("does not take a program that inherited an instance's environment for its gateway", () => {
    expect(describePortHolder(inherited(), probes("node vite.js", [instance()]))).toMatchObject({ kind: "program" });
  });

  it("names a daemon by the instance registered for its home", () => {
    expect(describePortHolder(inherited(), probes("node /opt/dist/src/gateway/daemon-entry.js", [instance()])))
      .toEqual({ kind: "instance", home, name: "work" });
  });

  it("names a registered instance whose foreground gateway carries no home", () => {
    record();
    expect(describePortHolder(unknown, probes("", [instance()]))).toEqual({ kind: "instance", home, name: "work" });
  });

  it("knows an unregistered gateway by its home's own record", () => {
    record();
    expect(describePortHolder(inherited(), probes(""))).toEqual({ kind: "instance", home });
  });

  it("still calls a foreground gateway an instance when nothing says whose", () => {
    expect(describePortHolder(unknown, probes("node /usr/local/bin/hundredfold start"))).toEqual({ kind: "instance", home: "unknown" });
  });

  it("keeps the refusal when the registry cannot be read", () => {
    const broken: HolderProbes = { ...probes("node daemon-entry.js"), instances: () => { throw new Error("bad registry"); } };
    expect(describePortHolder(inherited(), broken)).toEqual({ kind: "instance", home });
  });

  it("says which of the two it is", () => {
    expect(formatPortHeldError(PORT, { kind: "instance", home: "/h", name: "work" }, "/c.yaml"))
      .toContain('owned by another hundredfold instance "work" (HUNDREDFOLD_HOME=/h)');
    const program = formatPortHeldError(PORT, { kind: "program", pid: PID }, "/c.yaml");
    expect(program).toContain("in use by another program (pid 4242)");
    expect(program).not.toContain("--take-port");
  });
});

describe("isGatewayCommandLine", () => {
  it.each([
    "node /x/dist/src/gateway/daemon-entry.js",
    "node /usr/local/bin/hundredfold start",
    "node packages/hundredfold/dist/bin/hundredfold.js -i work start --port 7790",
    "hundredfold start",
    "node /x/node_modules/hundredfold/dist/bin/legacy-forwarder.js -i work start",
    "node --import tsx bin/hundredfold.ts start",
  ])("accepts %s", (command) => expect(isGatewayCommandLine(command)).toBe(true));

  it.each([
    "python3 -m http.server 8000",
    "node /home/u/hundredfold/server.js",
    "npm run start",
    "node /x/bin/hundredfold.js status",
  ])("rejects %s", (command) => expect(isGatewayCommandLine(command)).toBe(false));
});
