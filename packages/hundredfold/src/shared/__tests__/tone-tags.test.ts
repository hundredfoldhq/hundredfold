import { describe, expect, it } from "vitest";
import type { EngineRunOpts, StreamDelta } from "../types.js";
import { hidingToneTags, withoutToneTags } from "../tone-tags.js";

/** What a view and the voice pipeline get from a reply written in chunks of `size`. */
function stream(text: string, size: number): { shown: string; order: string[] } {
  const got: StreamDelta[] = [];
  const { opts, finish } = hidingToneTags({ prompt: "", cwd: "", onStream: (delta) => got.push(delta) } as EngineRunOpts);
  for (let i = 0; i < text.length; i += size) opts.onStream!({ type: "text", content: text.slice(i, i + size) });
  finish();
  const order: string[] = [];
  for (const { type, content } of got) {
    if (type === "tone") order.push(`<${content}>`);
    else if (order.length > 0 && !order.at(-1)!.startsWith("<")) order[order.length - 1] += content;
    else order.push(content);
  }
  return { shown: got.filter((delta) => delta.type === "text").map((delta) => delta.content).join(""), order };
}

describe("tone tags", () => {
  const CASES: Array<[written: string, shown: string]> = [
    ["[tone:happy] It worked! The rest is plain.", "It worked! The rest is plain."],
    ["It broke. [tone:sad] I'm sorry.", "It broke. I'm sorry."],
    ["It broke.[tone:sad] I'm sorry.", "It broke. I'm sorry."],
    ["[tone:happy]\n\nIt worked.", "It worked."],
    ["One.\n\n[tone:angry] Two.\n- [tone:sad] three", "One.\n\nTwo.\n- three"],
    ["**[tone:happy] Done**", "**Done**"],
    ["[tone:happy][tone:sad] Both.", "Both."],
    ["`npm test`[tone:happy] ok", "`npm test` ok"],
    ["**It broke.**[tone:sad] Sorry.", "**It broke.** Sorry."],
    ['He said "go."[tone:sad] Then left.', 'He said "go." Then left.'],
    ["Done 🎉[tone:happy] Next.", "Done 🎉 Next."],
    ["```\ncode\n```\n[tone:happy] Done.", "```\ncode\n```\nDone."],
  ];

  it("come out of the text wherever they stand, however it is streamed", () => {
    for (const [written, shown] of CASES) {
      expect(withoutToneTags(written)).toBe(shown);
      for (const size of [1, 2, 3, 7, written.length]) expect(stream(written, size).shown).toBe(shown);
    }
  });

  it("leave alone what is not a tag, a tag being written about, and one never finished", () => {
    for (const text of [
      "a [tone] b", "[to do] list", "x[t", "see [this](url)", "Write `[tone:happy]` first.", "Use `say [tone:sad] bye` here.", "Use ``a ` [tone:sad] b`` here.",
      "```\n[tone:sad] x\n```\nEnd", "~~~\n```\n[tone:sad] x\n~~~\nEnd", "cut off [tone:hap", "Subject: Hello\n[Tone: formal] Dear team,",
      "Template: [Tone: Friendly] [Audience: devs]", "[tone:formal] [Tone:happy] [tone: happy]",
    ]) {
      expect(withoutToneTags(text)).toBe(text);
      for (const size of [1, 4]) expect(stream(text, size).shown).toBe(text);
    }
  });

  it("cost no more than the text is long, when it has no spaces", () => {
    const cost = (length: number): number => {
      const text = `${"x".repeat(length)}\n\n[tone:happy] ${"*".repeat(length)}[tone:sad] Done.`;
      const from = performance.now();
      expect(withoutToneTags(text)).toBe(`${"x".repeat(length)}\n\n${"*".repeat(length)}Done.`);
      return performance.now() - from;
    };
    // The pattern this replaced took about 3 s here, and four times that for twice the length.
    expect(cost(40_000)).toBeLessThan(1_000);
  });

  it("are passed on in their place, for the voice", () => {
    for (const size of [1, 5, 100]) expect(stream("Well. [tone:sad] It broke. [tone:happy] Fixed!", size).order).toEqual(["Well. ", "<sad>", "It broke. ", "<happy>", "Fixed!"]);
  });

  it("let go of text held back where a new row starts, and mark only its first chunk", () => {
    const got: StreamDelta[] = [];
    const { opts } = hidingToneTags({ prompt: "", cwd: "", onStream: (d) => got.push(d) } as EngineRunOpts);
    opts.onStream!({ type: "text", content: "See [" });
    opts.onStream!({ type: "text", content: "\n\n[tone:happy] Done.", startsBlock: true });
    expect(got.map((d) => [d.type, d.content, d.startsBlock ?? false])).toEqual([
      ["text", "See ", false],
      ["text", "[", false],
      ["text", "\n\n", true],
      ["tone", "happy", false],
      ["text", "Done.", false],
    ]);
  });

  it("come out of a snapshot and a late answer too, and a tool call lets go of text held back", () => {
    const got: StreamDelta[] = [];
    const late: string[] = [];
    const { opts } = hidingToneTags({ prompt: "", cwd: "", onStream: (d) => got.push(d), onLateRecovery: (l) => late.push(l.result) } as EngineRunOpts);
    opts.onStream!({ type: "text_snapshot", content: "[tone:happy] Hi. [ton" });
    opts.onStream!({ type: "text_snapshot", content: "[tone:happy] Hi. [tone:sad] Bye." });
    opts.onStream!({ type: "text", content: " See [" });
    opts.onStream!({ type: "tool_use", content: "", toolName: "Bash" });
    opts.onLateRecovery!({ result: "[tone:sad] Late.", sessionId: "s" });
    expect(got.map((d) => `${d.type}:${d.content}`)).toEqual(["text_snapshot:Hi. ", "text_snapshot:Hi. Bye.", "text: See ", "text:[", "tool_use:"]);
    expect(late).toEqual(["Late."]);
  });
});
