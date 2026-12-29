import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-retired-plugins-"));
process.env.HUNDREDFOLD_HOME = home;

const { textWithoutKey } = await import("../config-document.js");
const { logger } = await import("../logger.js");
const { APPS_DOCS_URL, dismissPluginsNotice, pluginsNoticePending, retirePlugins } = await import("../retired-plugins.js");

const configPath = path.join(home, "config.yaml");
const config = () => fs.readFileSync(configPath, "utf8");

const BEFORE = `# The operator's own heading
gateway:
  port: 8123   # not the default

engines:
    default: claude      # four-space indent, kept as written

# Extensions this instance runs.
plugins:
  enabled:
  - inbox   # listed at the parent's indent
  settings:
    inbox: { dir: "/data/in" }
# disabled: none of them

# The order of the sidebar.
navigation:
  sidebar: [chat, "plugin:/inbox", todos]
`;

const AFTER = `# The operator's own heading
gateway:
  port: 8123   # not the default

engines:
    default: claude      # four-space indent, kept as written

# Extensions this instance runs.
# disabled: none of them

# The order of the sidebar.
navigation:
  sidebar: [chat, "plugin:/inbox", todos]
`;

describe("cutting a section out of config.yaml", () => {
  it("removes the section's lines and leaves every other byte as it was", () => {
    expect(textWithoutKey(BEFORE, "plugins")).toBe(AFTER);
  });

  it("handles the section being last, first, empty or on one line", () => {
    expect(textWithoutKey("a: 1\nplugins:\n  enabled: []\n", "plugins")).toBe("a: 1\n");
    expect(textWithoutKey("a: 1\nplugins:\n  enabled: []\n# the end\n", "plugins")).toBe("a: 1\n# the end\n");
    expect(textWithoutKey("plugins: {}\na: 1\n", "plugins")).toBe("a: 1\n");
    expect(textWithoutKey("a: 1\nplugins:\nb: 2", "plugins")).toBe("a: 1\nb: 2");
    expect(textWithoutKey("a: 1\r\nplugins:\r\n  enabled: []\r\nb: 2\r\n", "plugins")).toBe("a: 1\r\nb: 2\r\n");
  });

  it("takes a section written as a flow mapping over several lines", () => {
    expect(textWithoutKey("a: 1\nplugins: {\n  enabled: [x]\n}\nb: 2\n", "plugins")).toBe("a: 1\nb: 2\n");
  });

  it("rewrites a file that is one flow mapping, keeping the other keys in order", () => {
    expect(textWithoutKey("{b: 2, plugins: {}, a: 1}\n", "plugins")).toBe("{ b: 2, a: 1 }\n");
  });

  it("says nothing of a file without the section", () => {
    expect(textWithoutKey("a: 1\nnested:\n  plugins: 2\n", "plugins")).toBeNull();
    expect(textWithoutKey("", "plugins")).toBeNull();
  });

  it("refuses a file it cannot parse, and one whose other keys lean on the section", () => {
    expect(() => textWithoutKey("a: [1\nplugins: {}\n", "plugins")).toThrow(/not valid YAML/);
    expect(() => textWithoutKey("plugins: &p\n  x: 1\nother: *p\n", "plugins")).toThrow(/cannot remove/);
  });
});

describe("retiring plugins at boot", () => {
  const info = () => vi.mocked(logger.warn).mock.calls.map(([line]) => String(line));

  beforeEach(() => {
    for (const entry of fs.readdirSync(home)) fs.rmSync(path.join(home, entry), { recursive: true, force: true });
    fs.writeFileSync(configPath, "gateway: {}\n");
    vi.restoreAllMocks();
    vi.spyOn(logger, "warn").mockImplementation(() => {});
  });

  it("says nothing to an instance that never had plugins, the empty folder earlier versions made included", () => {
    fs.mkdirSync(path.join(home, "plugins"));
    fs.writeFileSync(path.join(home, "plugins", ".DS_Store"), "x");

    retirePlugins(home);

    expect(pluginsNoticePending(home)).toBe(false);
    expect(info()).toEqual([]);
    expect(config()).toBe("gateway: {}\n");
  });

  it("logs one line, once, for a plugin folder, and leaves the folder alone", () => {
    const file = path.join(home, "plugins", "inbox", "plugin.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");

    retirePlugins(home);
    retirePlugins(home);

    expect(info()).toEqual([expect.stringContaining(APPS_DOCS_URL)]);
    expect(pluginsNoticePending(home)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("{}");
  });

  it("removes the section, owner-only, and keeps the notice after it has gone", () => {
    fs.writeFileSync(configPath, BEFORE);

    retirePlugins(home);
    retirePlugins(home);

    expect(config()).toBe(AFTER);
    if (process.platform !== "win32") expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    expect(info()).toHaveLength(1);
    expect(pluginsNoticePending(home)).toBe(true);
  });

  it("stays dismissed on later boots, though the folder is still there", () => {
    fs.mkdirSync(path.join(home, "plugins", "inbox"), { recursive: true });
    retirePlugins(home);

    dismissPluginsNotice(home);
    retirePlugins(home);

    expect(pluginsNoticePending(home)).toBe(false);
    expect(info()).toHaveLength(1);
  });

  it("leaves a config.yaml it cannot parse exactly as it was", () => {
    fs.writeFileSync(configPath, "plugins:\n  enabled: [x\n");

    retirePlugins(home);

    expect(config()).toBe("plugins:\n  enabled: [x\n");
    expect(info()).toEqual([expect.stringContaining("left as it is")]);
  });

  it("dismissing where there was never a notice writes nothing", () => {
    dismissPluginsNotice(home);
    expect(fs.existsSync(path.join(home, "state"))).toBe(false);
  });
});
