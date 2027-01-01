import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { HUNDREDFOLD_HOME, LOGS_DIR } from "../shared/paths.js";
import { pairCommandFor, resolveHundredfoldInstance } from "../shared/home.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { loadConfig } from "../shared/config.js";
import { assertPortTakeoverAllowed, startForeground, startDaemon, getStatus, lookupPidOnPort, recordedGatewayPid, restartDetached, waitForDashboardReady, waitForPortListening } from "../gateway/lifecycle.js";
import { launchUnderway } from "../gateway/launch-record.js";
import { requestRestartFromGateway } from "./restart-request.js";
import { issueLocalBootstrapGrant, shouldRequireGatewayAuth } from "../gateway/auth.js";
import { gatewayBaseUrl } from "../gateway/gateway-info.js";

/** Best-effort: open the dashboard in the default browser. Never throws. */
function openBrowser(url: string): void {
  try {
    const isWin = process.platform === "win32";
    const cmd = process.platform === "darwin" ? "open" : isWin ? "cmd" : "xdg-open";
    const args = isWin ? ["/c", "start", "", url] : [url];
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* best-effort — never block startup on a missing opener */
  }
}

export interface StartOptions {
  daemon?: boolean;
  /** `false` returns as soon as the daemon is spawned, for a caller that does its own waiting. */
  wait?: boolean;
  port?: number;
  takePort?: boolean;
  /** Do nothing when the gateway is running or starting, rather than restart it. Implies daemon. */
  ifStopped?: boolean;
}

/** For a caller that must never interrupt a gateway, such as the desktop app. */
async function startIfStopped(config: ReturnType<typeof loadConfig>, port: number): Promise<void> {
  // Not the PID file, which can name a process id reused since.
  if (launchUnderway(HUNDREDFOLD_HOME) || recordedGatewayPid() !== undefined || await waitForPortListening(port, "127.0.0.1", 1)) {
    console.log("Gateway already running or starting.");
    return;
  }
  startDaemon(config, { ifStopped: true });
  console.log("Gateway started in background.");
}

function exitOnPortOwnershipError(err: unknown): never {
  if (err instanceof Error && (err.name === "PortOwnershipError" || err.name === "UnsafeContainerTakeoverError")) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const DAEMON_WAIT_MS = 20_000;

/** Say where the dashboard is once it answers, so what runs next (`pair`, a browser) finds it there. */
async function reportDaemonStart(config: HundredfoldConfig, daemon: ChildProcess): Promise<void> {
  const { host } = config.gateway;
  const port = config.gateway.port || 7777; // footgun: ok the same fallback runStart uses for a config.yaml with no port
  const url = gatewayBaseUrl({ host, port });
  const died = () => daemon.exitCode !== null || daemon.signalCode !== null;
  if (!(await waitForDashboardReady(port, new URL(url).hostname.replace(/^\[|\]$/g, ""), DAEMON_WAIT_MS, died))) {
    console.error(died()
      ? `The gateway stopped right after it started. See ${LOGS_DIR}, or run \`hundredfold start\` to watch it start.`
      : `Gateway started in background, but ${url} is not answering yet. Check \`hundredfold status\` and ${LOGS_DIR}.`);
    process.exitCode = 1;
    return;
  }
  console.log("Gateway started in background.");
  console.log(`Dashboard: ${url}`);
  if (shouldRequireGatewayAuth(config)) {
    console.log(`A new browser asks for a one-time code. Get one with: ${pairCommandFor(resolveHundredfoldInstance())}`);
  }
}

export async function runStart(opts: StartOptions): Promise<void> {
  if (!fs.existsSync(HUNDREDFOLD_HOME)) {
    console.error(
      `Error: ${HUNDREDFOLD_HOME} does not exist. Run "hundredfold setup" first.`
    );
    process.exit(1);
  }

  const config = loadConfig();

  // Allow CLI --port to override config
  if (opts.port) {
    config.gateway.port = opts.port;
  }

  const port = config.gateway.port || 7777; // footgun: ok the CLI's pre-existing fallback for a config.yaml with no port, hoisted unchanged
  try {
    assertPortTakeoverAllowed(port, { takePort: opts.takePort });
  } catch (err) {
    exitOnPortOwnershipError(err);
  }

  if (opts.ifStopped) return startIfStopped(config, port);

  // If a gateway is already running, `start` becomes a clean restart. Prefer
  // asking the gateway to spawn the helper itself; when this CLI is running
  // inside a Hundredfold session, that keeps the restart handoff out of the engine
  // process tree that the old gateway is about to interrupt. Both look at the
  // port this start targets, never the configured one --port replaced. A holder of that port that got past
  // the check above may be stopped, so it is restarted over whether or not it is this gateway.
  if (getStatus(port).running || lookupPidOnPort(port).status === "found") {
    if (await requestRestartFromGateway(fetch, { port })) {
      console.log("Gateway already running — restart requested from gateway.");
      return;
    }
    restartDetached({ takePort: opts.takePort, port });
    console.log("Gateway already running — restarting in background.");
    return;
  }

  if (opts.daemon) {
    const daemon = startDaemon(config);
    if (opts.wait === false) console.log("Gateway started in background.");
    else await reportDaemonStart(config, daemon);
  } else {
    const url = gatewayBaseUrl({ host: config.gateway.host, port });
    console.log(`Starting gateway on ${config.gateway.host || "127.0.0.1"}:${port}...`);
    // Open the dashboard once the server is up. Interactive foreground only, so
    // it never fires for the detached daemon child or in CI; opt out via
    // HUNDREDFOLD_NO_OPEN=1. The timer fires after startForeground yields to the loop.
    // unref so it never keeps the process alive; cleared if startup throws so we
    // don't open a browser to a gateway that failed to bind.
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    if (process.stdout.isTTY && !process.env.HUNDREDFOLD_NO_OPEN) {
      const launchUrl = new URL(url);
      launchUrl.hash = new URLSearchParams({ "hundredfold-bootstrap": issueLocalBootstrapGrant() }).toString();
      openTimer = setTimeout(() => openBrowser(launchUrl.toString()), 1200);
      openTimer.unref?.();
    }
    try {
      await startForeground(config);
    } catch (err) {
      if (openTimer) clearTimeout(openTimer);
      throw err;
    }
  }
}
