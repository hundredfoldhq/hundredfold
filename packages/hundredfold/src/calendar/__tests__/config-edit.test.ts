import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { editConfigText, readConfigSet } from "../runs/config-edit.js";
import { inspectConfig } from "../runs/config.js";

/** The form's edit of a file its owner also writes by hand (call C35): everything it does not name stays. */

const template = fs.readFileSync(new URL("../../../template/calendar.md", import.meta.url), "utf-8");
const RULES = "\n- Nothing before 10:00.   \n\n--- not a fence\n<!-- kept -->\n\ttabbed";
const file = (yaml: string, eol = "\n") => `---${eol}${yaml}${eol}---${eol}${RULES}`;

/** Files as people leave them. Each takes `freezeWindowMin: 45` with the rest intact. */
const EDITABLE: Record<string, string> = {
  "the template": template,
  "odd spacing and a last comment": file("freezeWindowMin:   60    # mine, do not touch\nhorizonDays: 14\n\n\n# tail note"),
  "odd indents and inline maps": file("runs:\n    hourly:   true   # x\nnotify: {blockStart: false,   leadMin: 5}\nfreezeWindowMin: 60"),
  "settings it does not know": file("myKey: [a,   b]   # why\nother: 'single'\nfreezeWindowMin: 60"),
  "words other YAML versions read differently": file("note: yes\nmode: 0o17\nn2: 017\nfreezeWindowMin: 60\nd: 2026-01-01"),
  "Windows line ends": file("freezeWindowMin: 60\r\n# c\r\nhorizonDays: 14", "\r\n"),
  "a quoted key": file("\"freezeWindowMin\": 60\nhorizonDays: 14"),
  "an alias the edited setting uses": file("a: &x 60\nfreezeWindowMin: *x\nhorizonDays: 14"),
  "an aliased mapping elsewhere": file("base: &b {hourly: false} # shared\nruns: *b\nfreezeWindowMin: 60"),
  "comments ruled with dashes": file("horizonDays: 7\n# ---- Buffers ----\nbufferBetweenBlocksMin: 15\nruns:\n  hourly: false"),
  "blank lines above the block": `\n  \n${file("# mine\nfreezeWindowMin: 60")}`,
  "a byte order mark": `\uFEFF${file("# mine\nfreezeWindowMin: 60")}`,
  "spaces after both fences": `---  \n# mine\nfreezeWindowMin: 60\n--- \n${RULES}`,
  "an empty block": "---\n---\n" + RULES,
  "only a comment": file("# nothing here"),
  "no block at all": "- Rules only.\n# a heading, not a comment\n",
};

/** Files where the edit would change something else, or cannot be made. */
const REFUSED: Record<string, string> = {
  "a setting given twice": file("freezeWindowMin: 60\nfreezeWindowMin: 30"),
  "an anchor another setting points at": file("freezeWindowMin: &x 60\nhorizonDays: *x"),
  "a block never closed": "---\nfreezeWindowMin: 60\n",
  "a block never closed, under a blank line": "\n---\nfreezeWindowMin: 60\n",
};

const edit = (text: string, set: object) => editConfigText(text, readConfigSet(set));
/** Every comment, and a heading in the rules, told without the parser under test. */
const commentsOf = (text: string) => text.match(/#[^\r\n]*/g) ?? [];

describe("editing one setting", () => {
  it.each(Object.entries(EDITABLE))("keeps everything else in a file with %s", (_name, text) => {
    const edited = edit(text, { freezeWindowMin: 45 })!;
    const before = inspectConfig(text);
    const after = inspectConfig(edited);
    expect(after.mapping).toEqual({ ...before.mapping, freezeWindowMin: 45 });
    expect(after.body).toBe(before.body);
    expect(commentsOf(edited)).toEqual(commentsOf(text));
  });

  it("changes nothing but that line in the file as shipped", () => {
    expect(edit(template, { freezeWindowMin: 45 })).toBe(template.replace("freezeWindowMin: 60", "freezeWindowMin: 45"));
  });

  it("does not tidy a file it has nothing to change in", () => {
    const text = EDITABLE["odd spacing and a last comment"]!;
    expect(edit(text, { freezeWindowMin: 60 })).toBe(text);
  });

  it("keeps Windows line ends throughout", () => {
    expect(edit(EDITABLE["Windows line ends"]!, { freezeWindowMin: 45 })!.split(RULES)[0]).not.toMatch(/[^\r]\n/);
  });

  it.each(Object.entries(REFUSED))("is refused for %s", (_name, text) => {
    expect(edit(text, { freezeWindowMin: 45 })).toBeUndefined();
  });

  it("is refused for a mapping that is an alias, whose other users would change too", () => {
    expect(edit(EDITABLE["an aliased mapping elsewhere"]!, { runs: { hourly: true } })).toBeUndefined();
  });

  it.each(["a---", "---", "a\n---\nb"])("takes a value with a fence's dashes in it: %j", (employee) => {
    const edited = edit(file("employee: null"), { employee })!;
    expect(inspectConfig(edited)).toMatchObject({ mapping: { employee }, body: RULES });
  });

  it("never puts a second settings block above the first", () => {
    for (const text of Object.values(EDITABLE)) expect(edit(text, { freezeWindowMin: 45 })!.match(/^\uFEFF?---[ \t]*\r?$/gm)).toHaveLength(2);
  });

  it("fills in one key of a nested setting the file leaves out", () => {
    expect(inspectConfig(edit(file("horizonDays: 14"), { notify: { dailyPlan: true } })!).mapping).toEqual({ horizonDays: 14, notify: { dailyPlan: true } });
  });
});
