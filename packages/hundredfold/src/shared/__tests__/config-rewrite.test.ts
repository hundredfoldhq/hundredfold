import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rewriteConfigText } from "../config-splice.js";
import { parseConfigYaml } from "../config-yaml.js";
import { expectPosixMode } from "../test-support/posix-mode.js";

const CONFIG = `# My gateway
gateway:   # where it listens
  port: 4100
  host: '127.0.0.1'   # this machine only

engines:
  default: claude
  claude:
    bin: claude
    model: opus # the big one
    fallback:
      # first choice
      - codex
      - grok   # then this
connectors: {}
portal:
  companyName: "Acme"
# the end
`;

/** `CONFIG` as a save of it with `change` applied leaves it. */
function saved(change: (config: any) => void, text = CONFIG): string {
  const wanted = parseConfigYaml(text) as any;
  change(wanted);
  return rewriteConfigText(text, wanted);
}

/** The expected text: `CONFIG` with one passage replaced, so that everything else must be byte for byte. */
const edited = (from: string, to: string, text = CONFIG): string => {
  expect(text).toContain(from);
  return text.replace(from, () => to);
};

describe("rewriteConfigText", () => {
  it("returns the text itself when nothing changed", () => {
    expect(saved(() => {})).toBe(CONFIG);
  });

  it("changes only the value that changed, keeping its quoting and the comment beside it", () => {
    expect(saved((c) => { c.gateway.port = 8000; })).toBe(edited("port: 4100", "port: 8000"));
    expect(saved((c) => { c.gateway.host = "0.0.0.0"; })).toBe(edited("'127.0.0.1'", "'0.0.0.0'"));
    expect(saved((c) => { c.portal.companyName = "Ac\"me"; })).toBe(edited('"Acme"', '"Ac\\"me"'));
    expect(saved((c) => { c.engines.claude.model = "sonnet"; })).toBe(edited("model: opus", "model: sonnet"));
  });

  it.each<[string, unknown, string]>([
    ["a string", "123456", "guildId: '123456'   # your server id"],
    ["a boolean", true, "guildId: true   # your server id"],
    ["an empty list", [], "guildId: []   # your server id"],
    ["a multi-line string", "a\nb", 'guildId: "a\\nb"   # your server id'],
    ["a mapping", { a: 1 }, "guildId:   # your server id\n  a: 1"],
  ])("fills an empty key with %s and leaves its comment where it was, once", (_what, value, expected) => {
    const text = "guildId:   # your server id\nlast: 1\n";
    expect(saved((c) => { c.guildId = value; }, text)).toBe(`${expected}\nlast: 1\n`);
  });

  it("fills an empty list entry that has a comment", () => {
    const text = "a:\n  -    # hint\n  - y\n";
    expect(saved((c) => { c.a[0] = "x"; }, text)).toBe("a:\n  - x    # hint\n  - y\n");
    expect(saved((c) => { c.a[0] = [{ id: "z" }]; }, text)).toBe("a:\n  -    # hint\n    - id: z\n  - y\n");
  });

  it("keeps each comment of a `[…]` list with its entry when entries have their own lines", () => {
    const text = "allow: [\n  one,   # first\n  two    # second\n]\n";
    expect(saved((c) => { c.allow.push("three"); }, text)).toBe("allow: [\n  one,   # first\n  two,    # second\n  three,\n]\n");
    expect(saved((c) => { c.allow.pop(); }, text)).toBe("allow: [\n  one,   # first\n]\n");
    expect(saved((c) => { c.allow = ["two", "three"]; }, text)).toBe("allow: [\n  two,    # second\n  three,\n]\n");
  });

  it("appends to a `[…]` list whose first entry is on the bracket's line without moving a comment", () => {
    const text = "allow: [one, # first\n  two # second\n]\n";
    expect(saved((c) => { c.allow.push("three"); }, text)).toBe("allow: [one, # first\n  two, # second\n  three,\n]\n");
  });

  it("adds a key after its siblings, at their indentation", () => {
    expect(saved((c) => { c.engines.claude.effortLevel = "high"; }))
      .toBe(edited("      - grok   # then this\n", "      - grok   # then this\n    effortLevel: high\n"));
    expect(saved((c) => { c.logging = { level: "debug" }; }))
      .toBe(edited("# the end\n", "logging:\n  level: debug\n# the end\n").replace('logging:\n  level: debug\n# the end\n', 'logging:\n  level: debug\n# the end\n'));
  });

  it("fills an empty `{}` with a block", () => {
    expect(saved((c) => { c.connectors = { slack: { botToken: "xoxb-fake" } }; }))
      .toBe(edited("connectors: {}", "connectors:\n  slack:\n    botToken: xoxb-fake"));
  });

  it("removes a key with its line, leaving the comments around it", () => {
    expect(saved((c) => { delete c.gateway.host; })).toBe(edited("  host: '127.0.0.1'   # this machine only\n", ""));
    expect(saved((c) => { delete c.engines.claude.fallback; }))
      .toBe(edited("    fallback:\n      # first choice\n      - codex\n      - grok   # then this\n", ""));
  });

  it("leaves the comments of a mapping that was emptied", () => {
    const text = "mcp:\n  # the only server\n  custom: {}\nlogging: {}\n";
    expect(saved((c) => { c.mcp = {}; }, text)).toBe("mcp: {}\n  # the only server\nlogging: {}\n");
  });

  it("changes a list entry by entry, each keeping its own comments", () => {
    expect(saved((c) => { c.engines.claude.fallback = ["codex", "hermes"]; }))
      .toBe(edited("- grok   # then this", "- hermes   # then this"));
    expect(saved((c) => { c.engines.claude.fallback.push("pi"); }))
      .toBe(edited("      - grok   # then this\n", "      - grok   # then this\n      - pi\n"));
    expect(saved((c) => { c.engines.claude.fallback.reverse(); }))
      // The comment above the first entry heads the list and stays; an entry's own travel with it.
      .toBe(edited("      - codex\n      - grok   # then this\n", "      - grok   # then this\n      - codex\n"));
    expect(saved((c) => { c.engines.claude.fallback = ["grok"]; }))
      .toBe(edited("      - codex\n", ""));
    expect(saved((c) => { c.engines.claude.fallback = []; }))
      .toBe(edited("fallback:\n      # first choice\n      - codex\n      - grok   # then this\n", "fallback: []\n      # first choice\n"));
  });

  const INSTANCES = `connectors:
  instances:
    - id: one
      type: discord
      botToken: fake-one   # the first bot
    # the second
    - id: two
      type: slack
      botToken: fake-two
    - { id: three, type: telegram, botToken: "fake-three" }
`;

  it("removes, renames and edits entries of a list of mappings by their ids", () => {
    expect(saved((c) => { c.connectors.instances.splice(0, 1); c.connectors.instances[0].type = "discord"; }, INSTANCES))
      .toBe(edited("    - id: one\n      type: discord\n      botToken: fake-one   # the first bot\n", "", INSTANCES).replace("type: slack", "type: discord"));
    expect(saved((c) => { c.connectors.instances[2].id = "four"; }, INSTANCES)).toBe(edited("id: three", "id: four", INSTANCES));
    expect(saved((c) => { c.connectors.instances.reverse(); }, INSTANCES)).toContain("    # the second\n    - id: two\n      type: slack");
    expect(saved((c) => { delete c.connectors.instances[0].id; }, INSTANCES))
      .toBe(edited("- id: one\n      type", "- type", INSTANCES));
    expect(saved((c) => { c.connectors.instances[2].employee = "vox"; }, INSTANCES))
      .toBe(edited('botToken: "fake-three" }', 'botToken: "fake-three", employee: vox }', INSTANCES));
    expect(saved((c) => { delete c.connectors.instances[2].type; }, INSTANCES))
      .toBe(edited("type: telegram, ", "", INSTANCES));
  });

  it("writes a multi-line string as a block, and keeps one it did not change", () => {
    const text = "voice:\n  stylePrompt: |\n    Speak plainly.\n    Be brief.\n  cues:\n    volume: 0.5\n";
    expect(saved((c) => { c.voice.cues.volume = 1; }, text)).toBe(edited("volume: 0.5", "volume: 1", text));
    const out = saved((c) => { c.voice.stylePrompt = "Speak slowly.\nPause.\n"; }, text);
    expect(out).toBe("voice:\n  stylePrompt: |\n    Speak slowly.\n    Pause.\n  cues:\n    volume: 0.5\n");
  });

  const ANCHORS = `defaults: &engine
  bin: claude   # shared
  model: opus
engines:
  claude: *engine
  codex:
    <<: *engine
    bin: codex
`;

  it("keeps anchors, and writes an alias out only where it has to differ", () => {
    expect(saved((c) => { c.engines.codex.bin = "codex2"; }, ANCHORS)).toBe(edited("bin: codex", "bin: codex2", ANCHORS));
    // Changing what one user of the anchor holds must not change the anchor or the others.
    const own = saved((c) => { c.engines.codex.model = "gpt"; }, ANCHORS);
    expect(own).toBe(edited("    bin: codex\n", "    bin: codex\n    model: gpt\n", ANCHORS));
    const split = saved((c) => { c.engines.claude = { bin: "claude", model: "haiku" }; }, ANCHORS);
    expect(split).toContain("  claude:\n    bin: claude\n    model: haiku\n");
    expect(split).toContain("defaults: &engine\n  bin: claude   # shared\n  model: opus\n");
  });

  it("keeps what an alias holds when its anchor is removed or changed", () => {
    for (const change of [
      (c: any) => { delete c.defaults; },
      (c: any) => { c.defaults.model = "sonnet"; },
      (c: any) => { c.defaults = "gone"; },
    ]) {
      const before = yaml.load(ANCHORS) as any;
      const wanted = structuredClone(before);
      // Break the sharing that the loader made, then change the anchored mapping alone.
      wanted.engines = JSON.parse(JSON.stringify(before.engines));
      wanted.defaults = { ...before.defaults };
      change(wanted);
      expect(yaml.load(rewriteConfigText(ANCHORS, wanted))).toEqual(wanted);
    }
  });

  it("keeps Windows line endings, a byte order mark and a missing final newline", () => {
    const windows = `\uFEFF${CONFIG.replaceAll("\n", "\r\n")}`;
    expect(saved((c) => { c.gateway.port = 1; }, windows)).toBe(windows.replace("port: 4100", "port: 1"));
    expect(saved((c) => { c.b = 2; }, "a: 1")).toBe("a: 1\nb: 2");
  });

  it("writes after the comments of a file that holds nothing else", () => {
    expect(rewriteConfigText("# empty\n", { a: 1 })).toBe("# empty\na: 1\n");
  });

  it("refuses a file that does not parse, and one that is not a mapping", () => {
    expect(() => rewriteConfigText("a: [1,\n", { a: 1 })).toThrow(/not valid YAML, so it was not overwritten/);
    expect(() => rewriteConfigText("a: 1\na: 2\n", { a: 3 })).toThrow(/not valid YAML/);
    expect(() => rewriteConfigText("- a\n", { a: 1 })).toThrow(/not a mapping/);
  });
});

describe("rewriteConfigText on layouts a hand-written file can have", () => {
  it.each<[string, string, (config: any) => void, string]>([
    ["a new entry of a `[…]` that starts beside a dash", "h:\n  - events: [x, y\n      ]\n", (c) => { c.h[0].events.push("z"); }, "h:\n  - events: [x, y,\n      z,\n      ]\n"],
    ["an anchor with no value and a comment", "a: &x   # hint\nb: 1\n", (c) => { c.a = "v"; }, "a: &x v   # hint\nb: 1\n"],
    ["an anchor with no value, given a mapping", "a: &x   # hint\nb: 1\n", (c) => { c.a = { k: 1 }; }, "a: &x   # hint\n  k: 1\nb: 1\n"],
    ["spaces where a value would be", "a:   \nb: 1\n", (c) => { c.a = "x\ny"; }, "a: |-\n  x\n  y\nb: 1\n"],
    ["a tag, which said what the old value was", "a: !!str 12   # n\n", (c) => { c.a = 5; }, "a: 5   # n\n"],
    ["a tag with no value", "a: !!null   # n\n", (c) => { c.a = [1]; }, "a: # n\n  - 1\n"],
    ["a key with no colon", "a: {b, c: 1}\n", (c) => { c.a.b = "x, y"; }, "a: {b: 'x, y', c: 1}\n"],
    ["a string that needs quotes inside a `[…]`", "a: [b, c]\n", (c) => { c.a[0] = "x, y"; }, "a: ['x, y', c]\n"],
    ["a comma after a tag", "a: {b: !!str , }\n", (c) => { c.a.c = 1; }, "a: {b: !!str , c: 1 , }\n"],
    ["the last entry of a `[…]` under another's comment", "a: [b, # about b\n  c]\n", (c) => { c.a.pop(); }, "a: [b, # about b\n  ]\n"],
    ["an empty `[ ]` beside what changed", "a: [ ]\nb: 1\n", (c) => { c.b = 2; }, "a: [ ]\nb: 2\n"],
    ["a comment beside a `|`", "a: | # why\n  x\n", (c) => { c.a = "z"; }, "a: z # why\n"],
    ["a comment between a key and its value", "a:\n  # why\n  x\n", (c) => { c.a = "z"; }, "a:\n  # why\n  z\n"],
    ["a list entry that becomes a mapping", "a:\n  - b   # why\n  - c\n", (c) => { c.a[0] = { d: 1 }; }, "a:\n  - # why\n    d: 1\n  - c\n"],
    ["one of several equal entries", "a:\n  -\n  -   # second\n", (c) => { c.a[0] = "x"; }, "a:\n  - x\n  -   # second\n"],
    ["a list that starts beside a dash", "a:\n  - - b   # why\n    - c\n", (c) => { c.a[0].push("d"); }, "a:\n  - - b   # why\n    - c\n    - d\n"],
    ["the first key of an entry, above a comment", "a:\n  - id: x\n    # about k\n    k: 1\n", (c) => { delete c.a[0].id; }, "a:\n  -\n    # about k\n    k: 1\n"],
    ["a string that ends in blank lines", "a: 1\n\n# end\n", (c) => { c.b = "x\n\n"; }, 'a: 1\nb: "x\\n\\n"\n\n# end\n'],
    ["a mapping written out under `<<`, which nothing touched", "a:\n  <<: { x: 1 }   # base\nb: 1\n", (c) => { c.b = 2; }, "a:\n  <<: { x: 1 }   # base\nb: 2\n"],
    ["an unquoted date, which is text", "a: 2023-06-01\nb: 1\n", (c) => { c.b = 2; }, "a: 2023-06-01\nb: 2\n"],
    ["lines that end in both ways", "a: 1\r\nb: 1\nc: 1\r\n", (c) => { c.b = 2; }, "a: 1\r\nb: 2\nc: 1\r\n"],
  ])("keeps %s", (_what, text, change, expected) => {
    expect(saved(change, text)).toBe(expected);
  });

  const BOTS = `connectors:
  instances:
    - id: support
      botToken: "111:FAKE"
      # allowFrom: [111]   (support)

    # The sales bot
    - id: sales
      botToken: "222:FAKE"
      # employee: sam   (sales)
# end
`;
  const SUPPORT = BOTS.slice(BOTS.indexOf("    - id: support"), BOTS.indexOf("\n    # The sales bot"));
  const SALES = BOTS.slice(BOTS.indexOf("\n    # The sales bot"), BOTS.indexOf("# end"));

  it.each<[string, (bots: any[]) => void, string]>([
    ["the entry after it is removed", (bots) => { bots.pop(); }, SUPPORT],
    ["its own entry is removed, and it goes", (bots) => { bots.shift(); }, SALES],
    ["entries change places", (bots) => { bots.reverse(); }, SALES + SUPPORT],
    ["one is added", (bots) => { bots.push({ id: "new" }); }, `${SUPPORT}${SALES}    - id: new\n`],
    ["the entry after it becomes another kind of value", (bots) => { bots[1] = "gone"; }, `${SUPPORT}    - gone\n`],
    ["a key is added to its entry", (bots) => { bots[0].type = "slack"; }, `${SUPPORT.replace("      # allow", "      type: slack\n      # allow")}${SALES}`],
  ])("keeps a setting commented out inside an entry with that entry when %s", (_what, change, expected) => {
    expect(saved((c) => { change(c.connectors.instances); }, BOTS)).toBe(`connectors:\n  instances:\n${expected}# end\n`);
  });

  it("does the same for the keys of a mapping", () => {
    const text = "connectors:\n  slack:\n    botToken: FAKE\n    # channel: ops   (slack)\n  telegram:\n    botToken: FAKE\n    # allowFrom: [1]   (telegram)\n# end\n";
    expect(saved((c) => { delete c.connectors.telegram; }, text)).toBe(edited("  telegram:\n    botToken: FAKE\n    # allowFrom: [1]   (telegram)\n", "", text));
    expect(saved((c) => { delete c.connectors.slack; }, text)).toBe(edited("  slack:\n    botToken: FAKE\n    # channel: ops   (slack)\n", "", text));
    expect(saved((c) => { c.connectors.discord = { x: 1 }; }, text)).toBe(edited("(telegram)\n", "(telegram)\n  discord:\n    x: 1\n", text));
  });

  it("removes a key that follows a block of lines and ends in a commented-out one", () => {
    const text = "a: |\n  x\nb:\n  c: 1\n  # d: 2\ne: 1\n";
    expect(saved((c) => { delete c.b; }, text)).toBe("a: |\n  x\ne: 1\n");
  });

  it("moves the entries of a `[…]` as they are written", () => {
    const text = "ids: [123456789012345678, 'b', 0x1F]\n";
    expect(saved((c) => { c.ids.reverse(); }, text)).toBe("ids: [0x1F, 'b', 123456789012345678]\n");
    expect(saved((c) => { c.ids.unshift("new"); }, text)).toBe("ids: [new, 123456789012345678, 'b', 0x1F]\n");
  });

  it("refuses a change around a layout that the two parsers read differently", () => {
    const text = "l:\n  - - a\n    -\n  # about two\n  - x: 1   # note\n";
    expect(() => saved((c) => { c.l.push("z"); }, text)).toThrow(/was not changed/);
    expect(saved((c) => { c.m = 1; }, text)).toBe(`${text}m: 1\n`);
  });

  const LAYOUTS = [
    `# top\na: &x   # c1\nb: !!str 12   # c2\nc:   \nd: 2023-06-01   # c3\ne: [ ]\nf: { }\ng: ~\n`,
    `l:   # c1\n- events: [x, y\n      ]   # c2\n  "on": {a: 1,   # c3\n    b: 2023-06-01 }\n# c4\n- [p, # c5\n   q]\n- - r   # c6\n  - s\n-   # c7\n- &n t   # c8\n`,
    `m:\n    n: |   # c1\n        one\n          two\n\n    o: >-\n        three\n    # c2\n    p:\n        - id: a   # c3\n          note:   # c4\n        # c5\n        - { id: b, note: , flag }   # c6\n    ? q\n    : r\nlast: 'it''s'   # c7`,
    `i:\n  - id: a\n    k: |\n      one\n    # c1\n\n  # c2\n  - id: b\n    m:\n      n: 1\n      # c3\n    # c4\n      # c5\nj:\n  k: 1\n  # c6\n# c7\n`,
  ];
  const NEW_VALUES = [5, "v", "2023-06-01", "a, b", "x\ny", "x\n\n", "", null, true, {}, [], { k: "v", n: [1, "x\ny"] }, [{ id: "z" }, "w"]];

  /** Every key and entry of `value`, as paths. */
  const pathsIn = (value: any, at: string[] = []): string[][] =>
    value && typeof value === "object" ? Object.keys(value).flatMap((key) => [[...at, key], ...pathsIn(value[key], [...at, key])]) : [];

  /** What `text` holds, with each value in turn replaced by each of the new ones, removed, and given a new key or entry. */
  function* everyEdit(text: string): Generator<any> {
    const fresh = (): any => JSON.parse(JSON.stringify(parseConfigYaml(text)));
    for (const path of pathsIn(fresh())) {
      const holderOf = (wanted: any): any => path.slice(0, -1).reduce((holder, key) => holder[key], wanted);
      const key = path.at(-1)!;
      for (const value of NEW_VALUES) {
        const replaced = fresh();
        holderOf(replaced)[key] = value;
        yield replaced;
        const grown = fresh();
        const inner = holderOf(grown)[key];
        if (Array.isArray(inner)) inner.push(value);
        else if (inner && typeof inner === "object") inner.added = value;
        yield grown;
      }
      const removed = fresh();
      const holder = holderOf(removed);
      if (Array.isArray(holder)) holder.splice(Number(key), 1);
      else delete holder[key];
      yield removed;
    }
  }

  it.each(LAYOUTS.flatMap((text, at) => [[`${at + 1}`, text], [`${at + 1} with Windows line endings`, text.replaceAll("\n", "\r\n")]]))(
    "writes any single change to layout %s so that both parsers read it, and repeats no comment",
    (_name, text) => {
      for (const wanted of everyEdit(text)) {
        const result = rewriteConfigText(text, wanted);
        const context = `${JSON.stringify(wanted)}\n${result}`;
        expect(parseConfigYaml(result), context).toEqual(wanted);
        expect(YAML.parseDocument(result).errors, context).toEqual([]);
        const comments = result.match(/# c\d/g) ?? [];
        expect(new Set(comments).size, context).toBe(comments.length);
        expect(rewriteConfigText(result, wanted), context).toBe(result);
      }
    },
  );
});

describe("config.yaml on disk", () => {
  let home: string;
  let file: string;
  const previousHome = process.env.HUNDREDFOLD_HOME;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-config-rewrite-"));
    file = path.join(home, "config.yaml");
    process.env.HUNDREDFOLD_HOME = home;
    vi.resetModules();
  });

  afterEach(() => {
    if (previousHome === undefined) delete process.env.HUNDREDFOLD_HOME;
    else process.env.HUNDREDFOLD_HOME = previousHome;
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("never overwrites a file that no longer parses", async () => {
    const { saveConfigAtomic } = await import("../config.js");
    const { patchConfigFile } = await import("../config-document.js");
    fs.writeFileSync(file, "gateway: [\n");

    expect(() => saveConfigAtomic({ gateway: { port: 1 } })).toThrow(/not overwritten/);
    expect(() => patchConfigFile(file, [{ path: ["gateway", "port"], value: 1 }])).toThrow(/not valid YAML/);
    expect(fs.readFileSync(file, "utf8")).toBe("gateway: [\n");
    expect(fs.readdirSync(home)).toEqual(["config.yaml"]);
  });

  it("does not write what a save only got from loading the file", async () => {
    const { saveConfigAtomic, loadConfig } = await import("../config.js");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const text = "# no logging, no connectors\nengines:\n  claude:\n    bin: claude\nsessions:\n  rateLimitStrategy: fallback # legacy\n";
    fs.writeFileSync(file, text);

    const loaded = loadConfig();
    expect(loaded.logging).toEqual({});
    expect(loaded.engines.claude.fallback).toEqual(["codex"]);
    expect(saveConfigAtomic(loaded)).toBe(text);
    expect(fs.readFileSync(file, "utf8")).toBe(text);
  });

  it("keeps the file's mode, and gives a new one to its owner alone", async () => {
    const { saveConfigAtomic } = await import("../config.js");
    saveConfigAtomic({ a: 1 });
    expectPosixMode(file, 0o600);
    fs.chmodSync(file, 0o640);
    saveConfigAtomic({ a: 2 });
    expectPosixMode(file, 0o640);
  });

  it.skipIf(process.platform === "win32")("writes through a symlink, relative or not yet pointing anywhere", async () => {
    const { saveConfigAtomic } = await import("../config.js");
    const { patchConfigFile } = await import("../config-document.js");
    fs.mkdirSync(path.join(home, "dotfiles"));
    const real = path.join(home, "dotfiles", "hf.yaml");
    fs.symlinkSync(path.join("dotfiles", "hf.yaml"), file);

    saveConfigAtomic({ a: 1 });
    fs.writeFileSync(real, "# mine\na: 1\n");
    saveConfigAtomic({ a: 2 });
    patchConfigFile(file, [{ path: ["b"], value: 3 }]);

    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, "utf8")).toBe("# mine\na: 2\nb: 3\n");
  });

  it.each([
    ["an alias", "d: &e {bin: claude}\nengines:\n  claude: *e\n  codex: *e\n"],
    ["a merge key", "d: &e {bin: claude}\nengines:\n  claude: {<<: *e}\n  codex: {<<: *e}\n"],
    ["an alias to a whole list entry", "d: &e {bin: claude}\nengines: {claude: *e, codex: *e}\n"],
  ])("patches only the path it names when that goes through %s", async (_what, text) => {
    const { patchConfigFile } = await import("../config-document.js");
    fs.writeFileSync(file, text);

    patchConfigFile(file, [{ path: ["engines", "codex", "bin"], value: "codex" }]);

    expect(yaml.load(fs.readFileSync(file, "utf8"))).toEqual({ d: { bin: "claude" }, engines: { claude: { bin: "claude" }, codex: { bin: "codex" } } });
  });

  it("patches one key without moving anything else", async () => {
    const { patchConfigFile } = await import("../config-document.js");
    fs.writeFileSync(file, "hooks:\n- name: a   # first\n  enabled: true\ncalendar:\n# runs:\n");

    patchConfigFile(file, [{ path: ["hooks", 0, "enabled"], value: false }, { path: ["calendar", "runs", "concurrency"], value: 3 }]);

    expect(fs.readFileSync(file, "utf8")).toBe("hooks:\n- name: a   # first\n  enabled: false\ncalendar:\n  runs:\n    concurrency: 3\n# runs:\n");
  });
});
