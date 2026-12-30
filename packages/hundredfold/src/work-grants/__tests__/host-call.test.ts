import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createHostCall, type HostCallOptions } from "../host-call.js";
import type { SyncRequest } from "../types.js";

/** The transport, against a stand-in for the host's `grant` command and a stand-in for ssh. */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-host-call-"));
const standIn = path.join(dir, "cli.cjs");
fs.writeFileSync(standIn, `
const [, , grant, verb, extra] = process.argv;
let input = "";
process.stdin.on("data", (data) => { input += data; }).on("end", () => {
  if (verb === "sync") {
    const request = JSON.parse(input);
    if (request.gateway === "hang0000") return setTimeout(() => {}, 60_000);
    if (request.gateway === "held0000") {
      // Something that outlives the command and holds its output open.
      const left = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" });
      require("node:fs").writeFileSync(__filename + ".left", String(left.pid));
      return setTimeout(() => {}, 60_000);
    }
    process.stdout.write(JSON.stringify({ version: 1, grants: [], cursor: request.cursor + "+", load: {} }));
  } else if (verb === "check") {
    process.stdout.write(JSON.stringify({ ok: false, items: [] }));
    process.exit(1);
  } else if (verb === "cancel" && extra !== "0000000000000001") {
    process.stderr.write("noise\\nhundredfold grant: no such grant\\n");
    process.exit(1);
  }
});
`);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const request = (gateway = "0a0a0a0a"): SyncRequest => ({ gateway, policy: null, cursor: "aaaa:4", live: [] });

describe("this machine", () => {
  const call = createHostCall({ cliEntry: standIn });

  it("sends the request on standard input and reads the reply", async () => {
    await expect(call.sync("local", request())).resolves.toMatchObject({ version: 1, cursor: "aaaa:4+" });
  });

  it("gives up on a call that does not answer in time", async () => {
    const quick = createHostCall({ cliEntry: standIn, timeoutMs: 500 });
    await expect(quick.sync("local", request("hang0000"))).rejects.toThrow("no answer within 0.5 seconds");
  });

  it("gives up on time although something it started still holds its output", { timeout: 15_000 }, async () => {
    const quick = createHostCall({ cliEntry: standIn, timeoutMs: 2000 });
    try {
      await expect(quick.sync("local", request("held0000"))).rejects.toThrow("no answer within 2 seconds");
    } finally {
      process.kill(Number(fs.readFileSync(`${standIn}.left`, "utf-8")));
    }
  });

  it("takes a check's report whatever it exits with, and a cancel's failure from its last words", async () => {
    await expect(call.check("local")).resolves.toEqual({ ok: false, items: [] });
    await expect(call.cancel("local", "0000000000000001")).resolves.toBeUndefined();
    await expect(call.cancel("local", "0000000000000002")).rejects.toThrow("hundredfold grant: no such grant");
  });

  it("says why when there is no such command", async () => {
    const missing = createHostCall({ cliEntry: path.join(dir, "absent.cjs") });
    await expect(missing.sync("local", request())).rejects.toThrow(/./);
  });
});

describe("another machine", () => {
  const facts = vi.fn(async () => ({ nodeBin: "/opt/node", entryDir: "/opt/hf/dist/src/mcp" })) as unknown as HostCallOptions["facts"];

  it("runs that host's own command over ssh, every word quoted", async () => {
    const ssh = vi.fn(async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ version: 1, grants: [], cursor: "aaaa:0", load: {} }) }));
    await createHostCall({ ssh, facts }).sync("agent@box", request());
    expect(ssh).toHaveBeenCalledWith("agent@box", ["'/opt/node' '/opt/hf/dist/bin/hundredfold.js' 'grant' 'sync'"], {
      stdin: JSON.stringify(request()), timeoutMs: 20_000,
    });
  });

  it("refuses a reply that is not the contract's", async () => {
    const ssh = vi.fn(async () => ({ code: 0, stderr: "", stdout: '{"version":2}' }));
    await expect(createHostCall({ ssh, facts }).sync("box", request())).rejects.toThrow("the reply was not understood");
    ssh.mockResolvedValue({ code: 255, stderr: "ssh: connect to host box: No route to host\n", stdout: "" });
    await expect(createHostCall({ ssh, facts }).sync("box", request())).rejects.toThrow("No route to host");
  });
});
