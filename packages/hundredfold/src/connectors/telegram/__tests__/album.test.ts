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

    expect(await first).toEqual({ first: true, addressText: "@dev look", answers: undefined });
    expect(await second).toEqual({ first: false, addressText: "@dev look", answers: undefined });
  });

  it("takes the earliest caption that names somebody, whatever order the parts arrive in", async () => {
    const gate = new AlbumGate(1_000);
    const later = gate.join("1:a", { messageId: 12, addressText: "@two" });
    const plain = gate.join("1:a", { messageId: 10, addressText: "holiday" });
    void gate.join("1:a", { messageId: 11, addressText: "@one", answers: "dev" });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await plain).toEqual({ first: true, addressText: "@one", answers: "dev" });
    expect(await later).toMatchObject({ first: false, addressText: "@one" });
  });

  it("keeps albums apart, and starts afresh for one seen again later", async () => {
    const gate = new AlbumGate(1_000);
    const one = gate.join("1:a", { messageId: 1, addressText: "@dev" });
    const two = gate.join("2:a", { messageId: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await one).addressText).toBe("@dev");
    expect((await two).addressText).toBeUndefined();

    const again = gate.join("1:a", { messageId: 3 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await again).toEqual({ first: true, addressText: undefined, answers: undefined });
  });
});
