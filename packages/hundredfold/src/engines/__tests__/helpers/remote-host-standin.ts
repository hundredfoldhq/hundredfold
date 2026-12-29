import type { spawn as spawnType } from "node:child_process";
import net from "node:net";
import path from "node:path";

/**
 * A stand-in for the `ssh` the gateway spawns, for tests of a remote session against a host that is this machine.
 *
 * The remote command words run in a local `sh -c`, as the host's shell would run them, with a login environment the test
 * chooses (`login`) and in the directory it names (`cwd`); `-L` forwards are real TCP forwards, so the gateway reaches a
 * server it started through the forward as it does in production; `-R` is ignored (nothing here dials the gateway).
 * Everything else the gateway spawns is passed through.
 */
export interface RemoteHostStandIn {
  /** Every remote command, in order. */
  commands: string[];
  /** Every ssh argv. */
  argv: string[][];
  /** What the host's login environment holds when a command starts. */
  login: Record<string, string>;
  /** Where the command starts (the ssh client's own directory). */
  cwd: string;
  /** Every process started for a remote command, to end at the test's close. */
  children: Array<{ pid?: number }>;
  /** Every forward listener, to close at the test's close. */
  proxies: Array<{ close: () => void }>;
}

export function standInSpawn(actual: typeof spawnType, state: RemoteHostStandIn): typeof spawnType {
  return ((command: string, args: readonly string[], options: Record<string, unknown>) => {
    if (path.basename(command) !== "ssh") return actual(command, args as string[], options as never);
    const list = [...args];
    state.argv.push(list);
    const dash = list.indexOf("--");
    const remote = list.slice(dash + 2).join(" ");
    state.commands.push(remote);
    const servers: net.Server[] = [];
    for (let i = 0; i < dash; i++) {
      const forward = list[i] === "-L" ? /^127\.0\.0\.1:(\d+):127\.0\.0\.1:(\d+)$/.exec(list[i + 1] ?? "") : null;
      if (!forward) continue;
      const server = net.createServer((client) => {
        const upstream = net.connect({ host: "127.0.0.1", port: Number(forward[2]) });
        client.pipe(upstream).pipe(client);
        const end = () => { client.destroy(); upstream.destroy(); };
        client.on("error", end); upstream.on("error", end); client.on("close", end); upstream.on("close", end);
      });
      server.listen(Number(forward[1]), "127.0.0.1");
      servers.push(server);
      state.proxies.push({ close: () => server.close() });
    }
    const child = actual("sh", ["-c", remote], { ...options, cwd: state.cwd, env: state.login } as never);
    state.children.push(child);
    child.on("exit", () => { for (const server of servers) server.close(); });
    return child;
  }) as typeof spawnType;
}
