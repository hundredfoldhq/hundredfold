import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { AppCallFailure } from "../apps/call-failure.js";
import { APP_ID_PATTERN } from "../apps/discovery.js";
import { appRuntime } from "../apps/runtime.js";
import type { SharedStore } from "../apps/shared-store.js";
import { verifySessionCapability } from "../mcp/identity.js";
import { getSession } from "../sessions/registry.js";
import { logger } from "../shared/logger.js";
import { resolveCallerIdentity } from "./session-comm-guards.js";
import { trackHeartbeat } from "./ws-heartbeat.js";

/**
 * The socket half of an app's `shared` route (contract §9): a snapshot, then every change in order.
 *
 * The gateway's upgrade gate (server.ts) has refused a browser on a foreign origin, an unidentified tool and a
 * department-scoped session, and authenticated the caller where sign-in is on, before anything here runs. What is added
 * here is what the read routes add over HTTP (research R10): a caller with no identity at all reads nothing.
 */

const SHARED_PATH = /^\/api\/apps\/([^/]+)\/shared$/;

/** A client that has fallen this far behind is cut off; it reconnects to a fresh snapshot. */
export const MAX_BEHIND_BYTES = 32 * 1024 * 1024;

export function matchAppSharedPath(pathname: string): string | null {
  const id = SHARED_PATH.exec(pathname)?.[1];
  return id && APP_ID_PATTERN.test(id) ? id : null;
}

export interface AppSharedChannel {
  wss: WebSocketServer;
  /** `stillAdmitted` is asked once the app has been read: whether the gate would still have let this socket through. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, id: string, stillAdmitted: () => boolean): void;
  close(): Promise<void>;
}

/** A session that proves itself, or the operator. */
function mayRead(req: IncomingMessage, operatorAuthenticated: boolean): boolean {
  const { kind } = resolveCallerIdentity(req.headers, {
    sessionExists: (sessionId) => !!getSession(sessionId),
    verifySessionCapability,
    requireCapability: true,
    operatorAuthenticated,
  });
  return kind === "operator" || kind === "session";
}

function refuse(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function statusOf(err: unknown): string {
  if (err instanceof AppCallFailure) return err.code === "not-found" ? "404 Not Found" : "500 Internal Server Error";
  logger.error(`App shared data upgrade failed: ${err instanceof Error ? err.message : err}`);
  return "500 Internal Server Error";
}

/** The snapshot, then every change, to one client. */
export function attachShared(ws: WebSocket, store: SharedStore, id: string): void {
  const send = (text: string) => {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BEHIND_BYTES) return ws.terminate();
    ws.send(text);
  };
  // In one synchronous step, so no write falls between the snapshot and the subscription.
  send(JSON.stringify({ type: "snapshot", ...store.snapshot(id) }));
  const unsubscribe = store.subscribe(id, {
    change: (_change, json) => send(json()),
    reset: () => ws.close(1012, "app data reset"),
  });
  ws.on("close", unsubscribe);
  ws.on("error", unsubscribe);
}

/** One per gateway. `operatorAuthenticated` says whether an upgrade is the operator's, as it does for the other sockets. */
export function createAppSharedChannel(operatorAuthenticated: (req: IncomingMessage) => boolean): AppSharedChannel {
  // Clients only listen; writes are `POST /api/apps/<id>/shared/<key>`.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  return {
    wss,
    handleUpgrade(req, socket, head, id, stillAdmitted) {
      if (!mayRead(req, operatorAuthenticated(req))) return refuse(socket, "403 Forbidden");
      // Without a listener, a peer that resets while the app is being read would end the process.
      socket.on("error", () => socket.destroy());
      void (async () => {
        const runtime = appRuntime();
        if (!runtime) return refuse(socket, "404 Not Found");
        const store = await runtime.sharedFor(id);
        if (!stillAdmitted()) return refuse(socket, "401 Unauthorized");
        wss.handleUpgrade(req, socket, head, (ws) => {
          trackHeartbeat(ws);
          attachShared(ws, store, id);
        });
      })().catch((err) => refuse(socket, statusOf(err)));
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
