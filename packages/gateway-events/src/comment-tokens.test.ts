import { describe, expect, it } from "vitest"
import { activeSessionTag, insertSessionTag, parseSessionTags, scanSessionTags, scanTildeIds, sessionTagsInBody, withoutCode } from "./comment-tokens.js"

describe("session tags", () => {
  it("reads ~ and eight hex characters, lowercased", () => {
    expect(scanSessionTags("ask ~1F6a1e8b now")).toEqual([{ prefix: "1f6a1e8b", start: 4, end: 13 }])
    expect(scanSessionTags("~1f6a1e8b")).toHaveLength(1)
    expect(scanSessionTags("(~1f6a1e8b), ~2a3b4c5d.")).toHaveLength(2)
  })

  it("finds several on one line, each once, in order", () => {
    expect(parseSessionTags("~1f6a1e8b and ~2a3b4c5d and ~1f6a1e8b")).toEqual(["1f6a1e8b", "2a3b4c5d"])
  })

  it("takes no word, path, address, strikethrough or longer token for a tag", () => {
    for (const text of ["a~1f6a1e8b", "/~1f6a1e8b", "x.~1f6a1e8b", "~~1f6a1e8b~~", "~~1f6a1e8b", "~1f6a1e8bff", "~1f6a1e8", "~1f6a1e8z", "~1f6a1e8b_x", "~1f6a1e8b-2a3b"]) {
      expect(scanSessionTags(text), text).toEqual([])
    }
  })

  it("leaves a trailing hyphen as punctuation", () => {
    expect(scanSessionTags("~1f6a1e8b- next")).toHaveLength(1)
  })

  it("skips code: inline spans and fenced blocks, backtick or tilde", () => {
    expect(parseSessionTags("`~1f6a1e8b`")).toEqual([])
    expect(parseSessionTags("```\n~1f6a1e8b\n```")).toEqual([])
    expect(parseSessionTags("~~~\n~1f6a1e8b\n~~~\nthen ~2a3b4c5d")).toEqual(["2a3b4c5d"])
    expect(withoutCode("a `b` c")).toBe("a   c")
  })
})

describe("tags in a body, by position", () => {
  it("gives each tag's place in the body itself, with code skipped", () => {
    const body = "```\n~aaaaaaaa\n```\nask `~bbbbbbbb` and ~1f6a1e8b"
    const [token] = sessionTagsInBody(body)
    expect(sessionTagsInBody(body)).toHaveLength(1)
    expect(body.slice(token.start, token.end)).toBe("~1f6a1e8b")
  })

  it("reads the same tags as the prefix list on bodies where code sits against a tag", () => {
    for (const body of ["`x`~1f6a1e8b", "~1f6a1e8b`x`", "~1f6a1e8b-`x`", "\\`a ~1f6a1e8b\\` b", "```\nx\n```~1f6a1e8b", "a ~1f6a1e8b\n```\n~2a3b4c5d"]) {
      expect(sessionTagsInBody(body).map((t) => t.prefix)).toEqual(scanSessionTags(withoutCode(body)).map((t) => t.prefix))
    }
  })
})

describe("tag-shaped text", () => {
  it("is every ~ and eight hex characters, wherever it sits, and a tag is the subset the boundary rules accept", () => {
    const text = "a~1f6a1e8b _~2a3b4c5d_ ~3a4b5c6d ~~4a5b6c7d"
    expect(scanTildeIds(text).map((token) => token.prefix)).toEqual(["1f6a1e8b", "2a3b4c5d", "3a4b5c6d", "4a5b6c7d"])
    expect(scanSessionTags(text).map((token) => token.prefix)).toEqual(["3a4b5c6d"])
  })
})

describe("the ~ being typed", () => {
  it("is found at the caret, with what is typed after it", () => {
    expect(activeSessionTag("ask ~", 5)).toEqual({ start: 4, query: "" })
    expect(activeSessionTag("ask ~dev-a", 10)).toEqual({ start: 4, query: "dev-a" })
    expect(activeSessionTag("~1f6", 4)).toEqual({ start: 0, query: "1f6" })
  })

  it("is not found inside a word, a path or a strikethrough", () => {
    expect(activeSessionTag("a~b", 3)).toBeNull()
    expect(activeSessionTag("~~strike", 8)).toBeNull()
    expect(activeSessionTag("no tilde", 8)).toBeNull()
    expect(activeSessionTag("~a b", 4)).toBeNull()
  })

  it("is replaced by the tag and a space, and says where the caret goes", () => {
    expect(insertSessionTag("ask ~dev now", 4, 8, "1F6A1E8B-0000-4000-8000-000000000000")).toEqual({
      value: "ask ~1f6a1e8b  now",
      caret: 14,
    })
  })
})
