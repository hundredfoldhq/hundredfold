import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { parseProcListeners, pidsHoldingSockets, readProcListeners } from "../proc-port-owner.js";

const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const row = (local: string, state: string, inode: number) =>
  `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;

describe("parseProcListeners", () => {
  it("reads the address of each listener on the port", () => {
    const table = [
      HEADER,
      row("0100007F:1E61", "0A", 11), // 127.0.0.1:7777
      row("00000000:1E61", "0A", 12), // 0.0.0.0:7777
      row("0100007F:1E62", "0A", 13), // another port
      row("0100007F:1E61", "01", 14), // a connection, not a listener
    ].join("\n");
    expect(parseProcListeners(table, 7777)).toEqual([{ host: "127.0.0.1", inode: "11" }, { host: "*", inode: "12" }]);
  });

  it("reads IPv6 addresses, and IPv4 ones written as IPv6", () => {
    const table = [
      HEADER,
      row("00000000000000000000000001000000:1E61", "0A", 21),
      row("00000000000000000000000000000000:1E61", "0A", 22),
      row("0000000000000000FFFF00000100007F:1E61", "0A", 23),
    ].join("\n");
    expect(parseProcListeners(table, 7777).map((listener) => listener.host)).toEqual(["::1", "*", "127.0.0.1"]);
  });
});

describe.skipIf(process.platform !== "linux")("a real listener", () => {
  let server: net.Server | undefined;
  afterEach(() => { server?.close(); });

  it("is found with the process that holds it, and not once it is closed", async () => {
    server = net.createServer();
    await new Promise<void>((resolve) => { server!.listen(0, "127.0.0.1", resolve); });
    const { port } = server.address() as net.AddressInfo;

    const listeners = readProcListeners(port);
    expect(listeners.map((listener) => listener.host)).toEqual(["127.0.0.1"]);
    expect(pidsHoldingSockets(listeners.map((listener) => listener.inode))).toContain(process.pid);

    await new Promise((resolve) => { server!.close(resolve); });
    expect(readProcListeners(port)).toEqual([]);
  });
});
