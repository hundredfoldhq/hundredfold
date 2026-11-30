import { dlog } from "./debug-log";
import { nextReconnectDelay } from "./ws-backoff";
import { decodeGatewayEvent, type GatewayEventListener } from "@hundredfold/gateway-events";
import { gatewayTransport, type GatewaySocketConnection } from "./gateway-transport";

/**
 * App-level ping cadence. Keeps idle NAT/proxy/Tailscale flows warm and — paired
 * with the gateway's `ping`→`pong` echo — lets the watchdog observe server
 * liveness during quiet periods (a browser can't see protocol-level pongs).
 */
export const WS_PING_INTERVAL_MS = 25_000;
/**
 * If no frame (a `pong` or any real event) arrives within this window the socket
 * is presumed half-open and force-closed to trigger a reconnect. Must be safely
 * larger than the ping cadence so a healthy-but-idle socket is never reaped.
 */
export const WS_WATCHDOG_TIMEOUT_MS = 60_000;
/**
 * How long an open socket gets to answer a liveness probe (sent when the app
 * returns to the foreground) before it is replaced. A pong, or any other frame,
 * counts as an answer.
 */
export const WS_PROBE_TIMEOUT_MS = 8_000;

/** WebSocket.CONNECTING / OPEN, hoisted so this module doesn't depend on the global at parse time. */
const WS_CONNECTING = 0;
const WS_OPEN = 1;
const PING = JSON.stringify({ event: "ping" });

export interface GatewaySocket {
  /** Permanently close the socket and stop all timers/reconnects. */
  close: () => void;
  /** Reconnect now if the socket isn't already open (clears any pending backoff). */
  reconnect: () => void;
  /** Whether the underlying socket is currently OPEN. */
  isOpen: () => boolean;
  /**
   * Check the socket now, for when the app comes back to the foreground or the
   * network returns: reconnect at once if it isn't open; if it claims to be open,
   * ping it and replace it unless something answers within {@link WS_PROBE_TIMEOUT_MS}.
   */
  check: () => void;
}

export function createGatewaySocket(
  onEvent: GatewayEventListener,
  opts?: { onOpen?: () => void; onClose?: () => void },
): GatewaySocket {
  let ws: GatewaySocketConnection | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  /** Replacements since a socket last proved it can both send and receive (an answered ping). */
  let unproven = 0;
  let closed = false;

  function clearLiveTimers() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    clearProbe();
  }

  function clearProbe() {
    if (probeTimer) {
      clearTimeout(probeTimer);
      probeTimer = null;
    }
  }

  /**
   * Drop the current socket without waiting for it to say it is gone, and open a
   * fresh one now. Used when the socket is known to be unusable (a send failed,
   * it is not open, it went silent) because its own close event is not something to
   * wait for: the native transport's stream can end without delivering one, and a
   * socket that is already closed has nothing left to report. Its late events are
   * ignored by the identity guard in connect().
   */
  function replaceSocket(reason: string) {
    if (closed) return;
    dlog("ws", `${reason}; replacing the socket`);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const stale = ws;
    ws = null;
    clearLiveTimers();
    if (stale && stale.readyState !== 3 /* CLOSED */) {
      try {
        stale.close();
      } catch {
        /* ignore */
      }
    }
    opts?.onClose?.();
    if (unproven++ === 0) {
      connect();
      return;
    }
    // The socket that replaced the last one has not got a ping answered either: whatever is wrong is
    // not cured by reconnecting, so back off rather than churn a new socket every ping interval.
    const delay = nextReconnectDelay(unproven - 1);
    dlog("ws", `reconnect scheduled in ${delay}ms (replacement ${unproven})`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  /** One ping on the current socket; a socket that cannot take it is replaced. */
  function pingOrReplace() {
    const sock = ws;
    if (!sock || sock.readyState === WS_CONNECTING) return;
    if (sock.readyState !== WS_OPEN) {
      replaceSocket(`ping skipped, socket is not open (readyState ${sock.readyState})`);
      return;
    }
    try {
      sock.send(PING);
    } catch (err) {
      replaceSocket(`ping send failed: ${String(err)}`);
    }
  }

  // (Re)arm the silence watchdog. Called on open and on every inbound frame, so
  // a steady stream of events (or pongs) keeps it from ever firing.
  function armWatchdog() {
    if (watchdogTimer) clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(() => {
      replaceSocket("watchdog timeout — socket silent");
    }, WS_WATCHDOG_TIMEOUT_MS);
  }

  function startPing() {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(pingOrReplace, WS_PING_INTERVAL_MS);
  }

  function scheduleReconnect() {
    if (closed || reconnectTimer) return;
    const delay = nextReconnectDelay(attempt++);
    dlog("ws", `reconnect scheduled in ${delay}ms (attempt ${attempt})`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (closed) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    let sock: GatewaySocketConnection;
    try {
      sock = gatewayTransport().openSocket("/ws");
    } catch (err) {
      dlog("ws", `construct failed: ${String(err)}`);
      scheduleReconnect();
      return;
    }
    ws = sock;

    // All handlers are guarded by `sock !== ws`: once we replace `ws` (manual
    // reconnect, or a fresh connect after close), the previous socket's late
    // events become no-ops instead of spawning duplicate reconnects.
    sock.onopen = () => {
      if (sock !== ws) return;
      attempt = 0;
      armWatchdog();
      startPing();
      opts?.onOpen?.();
    };
    sock.onmessage = (e) => {
      if (sock !== ws) return;
      armWatchdog(); // any inbound byte proves the path is alive
      clearProbe();
      try {
        const data = JSON.parse(e.data);
        if (data?.event === "pong") {
          unproven = 0; // a ping went out and its answer came back
          return; // liveness only — nothing to dispatch
        }
        const frame = decodeGatewayEvent(data);
        if (!frame) {
          dlog("ws", `dropped invalid gateway event: ${String(data?.event)}`);
          return;
        }
        onEvent(frame);
      } catch (err) {
        dlog("ws", `dropped malformed frame: ${String(err)}`);
      }
    };
    sock.onclose = () => {
      if (sock !== ws) return;
      clearLiveTimers();
      opts?.onClose?.();
      scheduleReconnect();
    };
    sock.onerror = () => {
      if (sock !== ws) return;
      dlog("ws", "socket error");
      sock.close();
    };
  }

  function reconnectNow() {
    if (closed) return;
    if (ws && ws.readyState === WS_OPEN) return; // already healthy
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    attempt = 0;
    // Drop any half-open/connecting socket; its handlers no-op via the identity
    // guard once connect() reassigns `ws`.
    const stale = ws;
    ws = null;
    clearLiveTimers();
    if (stale && stale.readyState !== 3 /* CLOSED */) {
      try {
        stale.close();
      } catch {
        /* ignore */
      }
    }
    connect();
  }

  function check() {
    if (closed) return;
    if (!ws || ws.readyState !== WS_OPEN) {
      reconnectNow();
      return;
    }
    if (probeTimer) return; // a probe is already waiting for its answer
    try {
      ws.send(PING);
    } catch (err) {
      replaceSocket(`probe send failed: ${String(err)}`);
      return;
    }
    probeTimer = setTimeout(() => {
      probeTimer = null;
      replaceSocket("no answer to the liveness probe");
    }, WS_PROBE_TIMEOUT_MS);
  }

  connect();

  return {
    close: () => {
      closed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearLiveTimers();
      ws?.close();
    },
    reconnect: reconnectNow,
    isOpen: () => ws !== null && ws.readyState === WS_OPEN,
    check,
  };
}
