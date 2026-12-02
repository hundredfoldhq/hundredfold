import { describe, expect, it } from "vitest";
import { createHarness, playedAll } from "./hub-harness.js";
import { settle } from "./fakes.js";

/**
 * A turn that answers a notification (a child's report, another session's message) starts while the reply to the
 * person is still being spoken. It must not cut that reply off: its own reply is spoken after it.
 */
describe("a notification turn does not cut off the reply being spoken", () => {
  async function replyBeingSpoken() {
    const h = createHarness();
    const connection = h.connect();
    h.event("session:started", { userTurn: true });
    h.delta("text", "First one. First two. First three. ");
    h.event("session:completed", { result: "First one. First two. First three.", error: null });
    await settle();
    const sent = connection.socket.ofType("segment_start").map((f) => f.text);
    expect(sent).toContain("First one.");
    connection.socket.clear();
    return { h, sent, ...connection };
  }

  it("lets the old reply finish, then speaks the notification's reply", async () => {
    const { h, sent, socket, attachment } = await replyBeingSpoken();

    h.event("session:started", { userTurn: false });
    h.delta("text", "A message came in. ");
    h.event("session:completed", { result: "A message came in.", error: null });
    await settle();
    // The client plays what it was sent; the pipeline sends the next sentence as each one is played.
    for (let i = 0; i < 8; i += 1) {
      playedAll(socket, attachment);
      await settle();
    }

    expect(socket.ofType("stop_playback")).toHaveLength(0);
    // Nothing of the old reply was dropped, and the notification's reply comes after all of it.
    expect([...sent, ...socket.ofType("segment_start").map((f) => f.text)]).toEqual(["First one.", "First two.", "First three.", "A message came in."]);
  });

  it("a person's message still cuts the old reply off", async () => {
    const { h, socket } = await replyBeingSpoken();

    h.event("session:started", { userTurn: true });
    h.delta("text", "Fresh answer. ");
    h.event("session:completed", { result: "Fresh answer.", error: null });
    await settle();

    expect(socket.ofType("stop_playback")).toEqual([{ type: "stop_playback", reason: "new_reply" }]);
  });

  it("an event that does not say who started the turn is taken as a person's message", async () => {
    const { h, socket } = await replyBeingSpoken();

    h.event("session:started");
    h.delta("text", "Fresh answer. ");
    h.event("session:completed", { result: "Fresh answer.", error: null });
    await settle();

    expect(socket.ofType("stop_playback")).toEqual([{ type: "stop_playback", reason: "new_reply" }]);
  });
});
