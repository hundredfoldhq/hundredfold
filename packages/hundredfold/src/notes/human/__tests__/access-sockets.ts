import WebSocket from "ws";
import { found } from "./access-asking.js";
import { MARKED, type Reader, type World } from "./access-world.js";

/** The sockets that are about one chat: its terminal and its voice (T070). The feed's frames are searched by the test. */

/** Whether a socket opened, and what it was sent in its first moments. */
export function connect(world: World, url: string, headers: Record<string, string>): Promise<{ opened: boolean; heard: string[] }> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${world.port}${url}`, { headers, origin: world.base });
    const heard: string[] = [];
    socket.on("message", (data) => heard.push(String(data)));
    socket.on("open", () => setTimeout(() => { socket.close(); resolve({ opened: true, heard }); }, 20));
    socket.on("error", () => resolve({ opened: false, heard }));
  });
}

/** What somebody who may not read the note gets of each marked chat's socket that they would not of a chat that is not there. */
export async function socketComplaints(world: World, reader: Reader, kind: "pty" | "voice"): Promise<string[]> {
  const missing = await connect(world, `/ws/${kind}/00000000-0000-4000-8000-000000000000`, reader.headers);
  const complaints: string[] = [];
  for (const name of MARKED) {
    const answer = await connect(world, `/ws/${kind}/${world.marked[name]}`, reader.headers);
    const seen = found(world, answer.heard.join(" "), world.marked[name]);
    const what = `/ws/${kind}/: of ${name} as ${reader.name}`;
    if (answer.opened !== missing.opened) complaints.push(`${what}: opened ${answer.opened}, unlike for a chat that does not exist`);
    if (seen.words.length + seen.ids.length > 0) complaints.push(`${what}: was sent ${[...seen.words, ...seen.ids].join(", ")}`);
  }
  return complaints;
}
