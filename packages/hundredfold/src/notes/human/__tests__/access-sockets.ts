import WebSocket from "ws";
import { found, kept } from "./access-asking.js";
import { MARKED, type Reader, type World } from "./access-planted.js";

/** The sockets that are about one chat (T070): every `/ws/…/:` the route list asks. The feed's frames are searched by the test. */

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

/** What a reader gets of the socket of each chat kept from them that they would not of a chat that is not there. */
export async function socketComplaints(world: World, reader: Reader, route: string): Promise<string[]> {
  const missing = await connect(world, route.replace(":", "00000000-0000-4000-8000-000000000000"), reader.headers);
  const complaints: string[] = [];
  const hidden = world.hiddenFrom(reader);
  for (const name of MARKED.filter((one) => hidden.chats.has(one))) {
    const answer = await connect(world, route.replace(":", world.marked[name]), reader.headers);
    const given = kept(world, reader, found(world, answer.heard.join(" "), world.marked[name]));
    const what = `${route} of ${name} as ${reader.name}`;
    if (answer.opened !== missing.opened) complaints.push(`${what}: opened ${answer.opened}, unlike for a chat that does not exist`);
    if (given.length > 0) complaints.push(`${what}: was sent ${given.join(", ")}`);
  }
  return complaints;
}
