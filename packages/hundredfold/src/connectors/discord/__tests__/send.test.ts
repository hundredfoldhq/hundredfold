import { describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as Array<{ to: string; text: string }>);

vi.mock("discord.js", () => ({
  Client: vi.fn(function (this: any) {
    this.channels = {
      fetch: async (id: string) => ({ isTextBased: () => true, send: async (text: string) => { sent.push({ to: id, text }); return { id: "m1" }; } }),
    };
  }),
  GatewayIntentBits: {},
  Partials: {},
}));

const { DiscordConnector } = await import("../index.js");

describe("DiscordConnector: sending", () => {
  it("posts in the thread the target names", async () => {
    sent.length = 0;
    await new DiscordConnector({}).sendMessage({ channel: "channel-1", thread: "thread-1" }, "done");
    expect(sent).toEqual([{ to: "thread-1", text: "done" }]);
  });

  it("posts to the channel when the target names none", async () => {
    sent.length = 0;
    await new DiscordConnector({}).sendMessage({ channel: "channel-1" }, "done");
    expect(sent).toEqual([{ to: "channel-1", text: "done" }]);
  });

  it("posts to the channel when the thread is an empty string", async () => {
    sent.length = 0;
    await new DiscordConnector({}).sendMessage({ channel: "channel-1", thread: "" }, "done");
    expect(sent).toEqual([{ to: "channel-1", text: "done" }]);
  });
});
