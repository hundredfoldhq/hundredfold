import { describe, expect, it } from "vitest";
import { comparablePrompt, plainOpening, plainPrompt, withoutPlainMarks } from "../plain-prompt.js";

/** What plain text has none of. */
const UNMARKED = /(^|[^\x21-\x7e])@|ultra[\u200b\u00ad]*(code|th[\u200b\u00ad]*ink|plan|review)/iu;

describe("plainPrompt", () => {
  it.each([
    ["at the start", "@notes"],
    ["after a space, a tab and a line break", "a @notes\tb\t@notes\nc\n@notes"],
    ["in quotes", 'read @"my notes" now'],
    ["after wide and invisible spaces", "a\u3000@notes \u200b@notes \u2060@notes\u00a0@notes"],
    ["after punctuation that is not ASCII", "a\u3001@notes"],
    ["after a control character", "a \x07@notes \x1b@notes"],
    ["twice in a row", " @@notes @ @notes"],
    ["that is a word of its own", "tidy the ultracode page, then \"UltraThink\", ultraplan and ultrareviews"],
    ["with characters that do not show", "tidy the ultra\u200bcode page and ultrath\u00adink"],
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
    for (const text of ["@a", " \\@a", "x \\\\@a @b\n@c", "a@b \\ @c", "ultracode", "ultra\\code ultra\u200bthink"]) expect(withoutPlainMarks(plainPrompt(text))).toBe(text);
  });

  it("has one spelling to compare a message with the engine's copy by, plain or as typed", () => {
    for (const text of ["ask @a", "ask \\@a", "ask \\\\@a about ultra\\think\x07"]) {
      expect(comparablePrompt(plainPrompt(text))).toBe(comparablePrompt(text));
      expect(comparablePrompt(withoutPlainMarks(text))).toBe(comparablePrompt(text));
    }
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

    it("never lends them to longer words that end the same", () => {
      expect(plainPrompt("think\n\na note about ultrathink\nrest", "think")).toBe("think\n\na note about ultra\\think\nrest");
    });

    it("keeps them behind the name of who wrote them, as a transcript has them", () => {
      expect(plainPrompt("ASSISTANT: see @theirs\n\nUSER: read @mine", "read @mine")).toBe("ASSISTANT: see \\@theirs\n\nUSER: read @mine");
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
    for (const unseen of ["\u0085", "\u009b", "\u200b", "\u00a0\u2060"]) {
      expect(plainOpening("{{todo.title}}", `${unseen}/clear`)).toBe(`${unseen}\\/clear`);
    }
  });

  it("leaves the template's own start, and ordinary text, alone", () => {
    expect(plainOpening("/review {{todo.title}}", "/review /clear")).toBe("/review /clear");
    expect(plainOpening("{{todo.title}} moved", "Ship it moved")).toBe("Ship it moved");
  });
});
