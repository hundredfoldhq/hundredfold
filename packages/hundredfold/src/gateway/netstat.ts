import { execFileSync } from "node:child_process";

// The home rename loads this before the home is settled: nothing here may load shared/paths.

export interface NetstatListener {
  host: string;
  pid: number;
}

/** Split a `netstat -ano` address column into host and port. Windows renders
 *  IPv6 as `[::1]:8123` and IPv4 as `127.0.0.1:8123`. */
export function parseNetstatAddress(address: string): { host: string; port: number } | undefined {
  const ipv6 = address.match(/^\[([^\]]+)\]:(\d+)$/);
  if (ipv6) return { host: ipv6[1], port: Number(ipv6[2]) };
  const separator = address.lastIndexOf(":");
  if (separator === -1) return undefined;
  const port = Number(address.slice(separator + 1));
  return Number.isInteger(port) ? { host: address.slice(0, separator), port } : undefined;
}

/**
 * The processes listening on `port` in a `netstat -ano` table, or undefined when no row of it could be read.
 *
 * "Did the parser understand ANY row?" is a different question from "is there a listener?", and the two
 * must not collapse. No listener means the port is free. Understanding nothing at all means we cannot
 * say — and answering "free" there would walk a fresh gateway into EADDRINUSE instead of a clean
 * refusal, on whatever locale or SKU renders a shape this cannot read.
 *
 * Listening rows are identified by their wildcard foreign address rather than the state word, which
 * netstat localises.
 */
export function parseNetstatListeners(output: string, port: number): NetstatListener[] | undefined {
  // 4-column UDP rows carry no state/pid pair.
  const rows = output.split("\n").map((line) => line.trim().split(/\s+/)).filter((parts) => parts.length >= 5)
    .map(([, local, foreign, , pid]) => ({ local: parseNetstatAddress(local), foreign: parseNetstatAddress(foreign), pid: Number(pid) }));
  if (!rows.some((row) => row.local)) return undefined;
  return rows.flatMap(({ local, foreign, pid }) =>
    local?.port === port && foreign?.port === 0 && Number.isSafeInteger(pid) && pid > 0 ? [{ host: local.host, pid }] : []);
}

/**
 * The raw table. No shell, and no `findstr LISTENING`: that fails on non-English Windows, where netstat
 * localises the state column. The whole connection table can run to thousands of rows, well past Node's
 * 1MB default buffer; waitForPortFree polls this every 200ms for up to 10s, so it also needs a timeout,
 * and windowsHide keeps it from flashing a console window.
 */
export function readNetstatTable(): string {
  return execFileSync("netstat", ["-ano"], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
    timeout: 5_000,
    windowsHide: true,
  }).trim();
}
