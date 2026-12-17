import { describe, expect, it } from "vitest";
import { HELD_LINE, heldMessage, isHeldMessage, withoutControlCharacters } from "../line.js";

/** Every printable ASCII character, as the first character of a message. */
const FIRST_CHARACTERS = Array.from({ length: 0x7e - 0x21 + 1 }, (_, i) => String.fromCharCode(0x21 + i));

describe("a held session's message", () => {
  it("starts with the gateway's line, whatever the person wrote and however it starts", () => {
    for (const text of ["hello", "", "  leading space", "a\nb", ...FIRST_CHARACTERS.map((c) => `${c} text`)]) {
      const message = heldMessage(text);
      expect(message.startsWith(`${HELD_LINE}\n\n`)).toBe(true);
      expect(isHeldMessage(message)).toBe(true);
    }
  });

  it("keeps the person's words after the line", () => {
    expect(heldMessage("two\nlines")).toBe(`${HELD_LINE}\n\ntwo\nlines`);
  });

  it("holds no control character, in either control range, and keeps line breaks and tabs", () => {
    const controls = Array.from({ length: 0x20 }, (_, code) => code).filter((code) => code !== 9 && code !== 10 && code !== 13).map((code) => String.fromCharCode(code)).join("")
      + String.fromCharCode(0x7f) + String.fromCharCode(0x85) + String.fromCharCode(0x9b) + String.fromCharCode(0x2028);
    expect(withoutControlCharacters(`a\tb\n${controls}c`)).toBe("a\tb\nc");
    expect(isHeldMessage(heldMessage(`x${controls}y`))).toBe(true);
    expect(heldMessage(`x${controls}y`)).toContain("xy");
  });

  it("makes a carriage return a line break", () => {
    expect(withoutControlCharacters("a\r\nb\rc")).toBe("a\nb\nc");
  });

  it("is not a held message when the line is missing or a control character is in it", () => {
    expect(isHeldMessage("hello")).toBe(false);
    expect(isHeldMessage(`${HELD_LINE}\n\nhello${String.fromCharCode(27)}`)).toBe(false);
    expect(isHeldMessage(`text\n${HELD_LINE}\n\nhello`)).toBe(false);
  });
});
