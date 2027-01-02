import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlbumGate } from "../album.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("AlbumGate", () => {
  it("tells every part what the caption on any one of them says, once no more arrive", async () => {
    const gate = new AlbumGate(1_000);
    const first = gate.join("1:a", { messageId: 10, addressText: "" });
    await vi.advanceTimersByTimeAsync(900);
    const second = gate.join("1:a", { messageId: 11, addressText: "@dev look" });
    let settled = false;
    void first.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);

    expect(await first).toEqual({ addressText: "@dev look", answers: undefined });
    expect(await second).toEqual({ addressText: "@dev look", answers: undefined });
  });

  it("takes the earliest caption that names somebody, whatever order the parts arrive in", async () => {
    const gate = new AlbumGate(1_000);
    const later = gate.join("1:a", { messageId: 12, addressText: "@two" });
    const plain = gate.join("1:a", { messageId: 10, addressText: "holiday" });
    void gate.join("1:a", { messageId: 11, addressText: "@one", answers: "dev" });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await plain).toEqual({ addressText: "@one", answers: "dev" });
    expect(await later).toMatchObject({ addressText: "@one" });
  });

  it("gives a part that arrives late the album's answer at once, and adds only what the album had not said", async () => {
    const gate = new AlbumGate(1_000);
    const early = gate.join("1:a", { messageId: 1, addressText: "@dev look" });
    await vi.advanceTimersByTimeAsync(1_000);
    await early;

    await vi.advanceTimersByTimeAsync(30_000);
    expect(await gate.join("1:a", { messageId: 2, addressText: "@writer", answers: "writer" }))
      .toEqual({ addressText: "@dev look", answers: "writer" });

    const quiet = gate.join("1:b", { messageId: 3, addressText: "" });
    await vi.advanceTimersByTimeAsync(1_000);
    await quiet;
    expect((await gate.join("1:b", { messageId: 4, addressText: "@dev" })).addressText).toBe("@dev");
  });

  it("could be looked up when any part's reply could, which a late part does not undo", async () => {
    const gate = new AlbumGate(1_000);
    const failed = gate.join("1:a", { messageId: 1, lookup: "failed" });
    void gate.join("1:a", { messageId: 2, lookup: "done", answers: "dev" });
    const unknown = gate.join("1:b", { messageId: 3, lookup: "failed" });
    const plain = gate.join("1:b", { messageId: 4 });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await failed).toMatchObject({ lookup: "done", answers: "dev" });
    expect(await gate.join("1:a", { messageId: 5, lookup: "failed" })).toMatchObject({ lookup: "done", answers: "dev" });
    // None of an album is sent on when nobody can say who it answers.
    expect([(await unknown).lookup, (await plain).lookup]).toEqual(["failed", "failed"]);
  });

  it("keeps albums apart, and forgets one after a minute", async () => {
    const gate = new AlbumGate(1_000);
    const one = gate.join("1:a", { messageId: 1, addressText: "@dev" });
    const two = gate.join("2:a", { messageId: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await one).addressText).toBe("@dev");
    expect((await two).addressText).toBeUndefined();

    await vi.advanceTimersByTimeAsync(61_000);
    const again = gate.join("1:a", { messageId: 3 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await again).toEqual({ addressText: undefined, answers: undefined });
  });
});
