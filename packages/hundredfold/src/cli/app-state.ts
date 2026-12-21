import { WebSocket } from "ws";
import type { SharedSnapshot } from "../apps/shared-types.js";

/**
 * Every shared key of an app at once, for `hundredfold app <id> state`: the snapshot its socket opens with (contract §9),
 * which also holds what is still stored under keys the code no longer declares.
 */

const WAIT_MS = 30_000;

export function readSnapshot(url: string, headers: Record<string, string>): Promise<SharedSnapshot> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url.replace(/^http/, "ws"), { headers, handshakeTimeout: WAIT_MS });
    const timer = setTimeout(() => fail(new Error("the gateway sent nothing")), WAIT_MS);
    const fail = (error: Error) => {
      clearTimeout(timer);
      socket.terminate();
      reject(error);
    };
    socket.on("error", fail);
    socket.on("close", () => fail(new Error("the gateway closed the connection")));
    socket.once("message", (data) => {
      clearTimeout(timer);
      const { type: _type, ...snapshot } = JSON.parse(String(data)) as SharedSnapshot & { type: string };
      socket.removeAllListeners("close");
      socket.close();
      resolve(snapshot);
    });
  });
}
