import { describe, expect, it } from "vitest";
import { appSettings, decidedAppLists, isAppEnabled } from "../config.js";

describe("isAppEnabled", () => {
  it("is off unless the operator named the app", () => {
    expect(isAppEnabled("a", {})).toBe(false);
    expect(isAppEnabled("a", { apps: {} })).toBe(false);
    expect(isAppEnabled("a", { apps: { enabled: ["b"] } })).toBe(false);
    expect(isAppEnabled("a", { apps: { enabled: ["a"] } })).toBe(true);
  });

  it("lets disabled win when an app is in both lists", () => {
    expect(isAppEnabled("a", { apps: { enabled: ["a"], disabled: ["a"] } })).toBe(false);
  });

  it("stays off when a list is mistyped, rather than enabling everything", () => {
    expect(isAppEnabled("a", { apps: { enabled: "a" as unknown as string[] } })).toBe(false);
    expect(isAppEnabled("a", { apps: { enabled: [1, null, "a"] as unknown as string[] } })).toBe(true);
    expect(isAppEnabled("a", { apps: "yes" as unknown as { enabled: string[] } })).toBe(false);
  });
});

describe("decidedAppLists", () => {
  it("enabling clears a stale disabled entry, so the decision takes effect", () => {
    const lists = decidedAppLists({ enabled: ["x"], disabled: ["a", "y"] }, "a", true);
    expect(lists).toEqual({ enabled: ["x", "a"], disabled: ["y"] });
    expect(isAppEnabled("a", { apps: lists })).toBe(true);
  });

  it("disabling adds to disabled and removes from enabled, without repeating an entry", () => {
    const lists = decidedAppLists({ enabled: ["a", "x"], disabled: ["a"] }, "a", false);
    expect(lists).toEqual({ enabled: ["x"], disabled: ["a"] });
    expect(isAppEnabled("a", { apps: lists })).toBe(false);
  });
});

describe("appSettings", () => {
  it("returns a copy of the app's own settings, and nothing for a shape that is not an object", () => {
    const config = { apps: { settings: { a: { url: "u" }, b: ["x"], c: "text" } } } as unknown as Parameters<typeof appSettings>[1];
    const settings = appSettings("a", config);
    expect(settings).toEqual({ url: "u" });
    settings.url = "changed";
    expect((config.apps?.settings?.a as { url: string }).url).toBe("u");
    expect(appSettings("b", config)).toEqual({});
    expect(appSettings("c", config)).toEqual({});
    expect(appSettings("zzz", config)).toEqual({});
    expect(appSettings("a", {})).toEqual({});
  });
});
