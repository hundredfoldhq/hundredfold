import fs from "node:fs";
import path from "node:path";

/**
 * Who listens on a port, from Linux's own socket tables. Not lsof: slim images have none, and Alpine's
 * ignores every flag and exits 0, which reads as "nothing is listening".
 */

const LISTEN = "0A";

export interface ProcListener {
  /** As `lsof -n` prints it: an address, or `*` for every interface. */
  host: string;
  inode: string;
}

/** The kernel prints an address as 32-bit words, each in the machine's (little-endian) byte order. */
function decodeAddress(hex: string): string {
  const bytes = hex.match(/.{8}/g)!.flatMap((word) => word.match(/../g)!.reverse().map((byte) => parseInt(byte, 16)));
  if (bytes.every((byte) => byte === 0)) return "*";
  if (bytes.length === 4) return bytes.join(".");
  const groups = Array.from({ length: 8 }, (_, i) => ((bytes[i * 2] << 8) | bytes[i * 2 + 1]).toString(16));
  if (groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff") return bytes.slice(12).join(".");
  return new URL(`http://[${groups.join(":")}]`).hostname.slice(1, -1);
}

/** The listeners on `port` in the text of /proc/net/tcp or /proc/net/tcp6. */
export function parseProcListeners(table: string, port: number): ProcListener[] {
  return table.split("\n").slice(1).flatMap((line) => {
    const [, local, , state, , , , , , inode] = line.trim().split(/\s+/);
    if (state !== LISTEN || !inode) return [];
    const [address, hexPort] = local.split(":");
    return parseInt(hexPort, 16) === port ? [{ host: decodeAddress(address), inode }] : [];
  });
}

export function readProcListeners(port: number): ProcListener[] {
  const ipv4 = parseProcListeners(fs.readFileSync("/proc/net/tcp", "utf-8"), port);
  let ipv6 = "";
  try { ipv6 = fs.readFileSync("/proc/net/tcp6", "utf-8"); } catch { /* IPv6 is off */ }
  return [...ipv4, ...parseProcListeners(ipv6, port)];
}

function socketLinks(inodes: string[]): Set<string> {
  return new Set(inodes.map((inode) => `socket:[${inode}]`));
}

/** Throws where the process's descriptors cannot be read: it has ended, or is another user's. */
function holdsSocket(pid: number, links: Set<string>): boolean {
  const dir = path.join("/proc", String(pid), "fd");
  return fs.readdirSync(dir).some((fd) => {
    try { return links.has(fs.readlinkSync(path.join(dir, fd))); } catch { return false; }
  });
}

/** Whether `pid` itself listens on `port`. Throws where that cannot be read. */
export function procPidListensOn(pid: number, port: number): boolean {
  const listeners = readProcListeners(port);
  return listeners.length > 0 && holdsSocket(pid, socketLinks(listeners.map((listener) => listener.inode)));
}

/** Processes holding one of these sockets open. Another user's process cannot be read, so it is not among them. */
export function pidsHoldingSockets(inodes: string[]): number[] {
  const links = socketLinks(inodes);
  return fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => {
    try { return holdsSocket(pid, links); } catch { return false; }
  });
}
