import fs from "node:fs";
import { spawn } from "node:child_process";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { loadConfig } from "../shared/config.js";
import { assertPortTakeoverAllowed, startForeground, startDaemon, getStatus, restartDetached, waitForPortListening } from "../gateway/lifecycle.js";
import { launchUnderway } from "../gateway/launch-record.js";
import { requestRestartFromGateway } from "./restart-request.js";
import { issueLocalBootstrapGrant } from "../gateway/auth.js";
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
  port?: number;
  takePort?: boolean;
  /** Do nothing when the gateway is running or starting, rather than restart it. Implies daemon. */
  ifStopped?: boolean;
}

/** For a caller that must never interrupt a gateway, such as the desktop app. */
async function startIfStopped(config: ReturnType<typeof loadConfig>, port: number): Promise<void> {
  // Not the PID file, which can name a process id reused since.
  if (launchUnderway(HUNDREDFOLD_HOME) || await waitForPortListening(port, "127.0.0.1", 1)) {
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
  // port this start targets, never the configured one --port replaced.
  if (getStatus(port).running) {
    if (await requestRestartFromGateway(fetch, { port })) {
      console.log("Gateway already running — restart requested from gateway.");
      return;
    }
    restartDetached({ takePort: opts.takePort, port });
    console.log("Gateway already running — restarting in background.");
    return;
  }

  if (opts.daemon) {
    startDaemon(config);
    console.log("Gateway started in background.");
  } else {
    const url = gatewayBaseUrl({ host: config.gateway.host, port: config.gateway.port });
    console.log(`Starting gateway on ${config.gateway.host}:${config.gateway.port}...`);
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
