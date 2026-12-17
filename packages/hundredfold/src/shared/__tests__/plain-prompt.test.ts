import { describe, expect, it } from "vitest";
import { plainOpening, plainPrompt, withoutPlainMarks } from "../plain-prompt.js";

/** What plain text has none of. */
const UNMARKED = /(^|[^\x21-\x7e])@/;

describe("plainPrompt", () => {
  it.each([
    ["at the start", "@notes"],
    ["after a space, a tab and a line break", "a @notes\tb\t@notes\nc\n@notes"],
    ["in quotes", 'read @"my notes" now'],
    ["after wide and invisible spaces", "a\u3000@notes \u200b@notes \u2060@notes\u00a0@notes"],
    ["after punctuation that is not ASCII", "a\u3001@notes"],
    ["after a control character", "a \x07@notes \x1b@notes"],
    ["twice in a row", " @@notes @ @notes"],
  ])("makes a name plain %s", (_where, text) => {
    expect(text).toMatch(UNMARKED);
    expect(plainPrompt(text)).not.toMatch(UNMARKED);
  });

  it("leaves addresses, versions, and text with nothing in it to act on, as written", () => {
    for (const text of ["mail ann@example.com", "npm i left-pad@1.3.0", 'import x from "@/ui"', "plain words\n\tand lines"]) {
      expect(plainPrompt(text)).toBe(text);
    }
  });

  it("keeps text, tabs and line breaks, and nothing else", () => {
    expect(plainPrompt("one\x1b[0mtwo\x15\r\n\tthree\x9b")).toBe("one[0mtwo\r\n\tthree");
  });

  it("gives back what was written, however many backslashes it had", () => {
    for (const text of ["@a", " \\@a", "x \\\\@a @b\n@c", "a@b \\ @c"]) expect(withoutPlainMarks(plainPrompt(text))).toBe(text);
  });

  describe("with the operator's own words", () => {
    it("keeps them as typed, and makes everything around them plain", () => {
      const typed = "compare @mine with\n@other";
      expect(plainPrompt(`USER: see @theirs\n\nCURRENT MESSAGE:\n${typed}\n\n[Reminder] ask @someone`, typed))
        .toBe(`USER: see \\@theirs\n\nCURRENT MESSAGE:\n${typed}\n\n[Reminder] ask \\@someone`);
    });

    it("keeps only the message itself when the same words are quoted earlier", () => {
      expect(plainPrompt("USER: @mine\n\nCURRENT MESSAGE:\n@mine", "@mine")).toBe("USER: \\@mine\n\nCURRENT MESSAGE:\n@mine");
    });

    it("never lends them to longer words that start the same", () => {
      expect(plainPrompt("CURRENT MESSAGE:\n@\n\ntitle @theirs", "@")).toBe("CURRENT MESSAGE:\n@\n\ntitle \\@theirs");
      expect(plainPrompt("title @theirs", "@")).toBe("title \\@theirs");
    });

    it("makes all of it plain when the prompt does not carry them whole", () => {
      expect(plainPrompt("USER: @mine and mo… [clipped]", "@mine and more")).toBe("USER: \\@mine and mo… [clipped]");
    });
  });
});

describe("plainOpening", () => {
  it("makes a value filled in at the start words", () => {
    expect(plainOpening("{{todo.title}} moved", "/clear moved")).toBe("\\/clear moved");
    expect(plainOpening("{{todo.title}}", " !ls")).toBe(" \\!ls");
  });

  it("leaves the template's own start, and ordinary text, alone", () => {
    expect(plainOpening("/review {{todo.title}}", "/review /clear")).toBe("/review /clear");
    expect(plainOpening("{{todo.title}} moved", "Ship it moved")).toBe("Ship it moved");
  });
});
