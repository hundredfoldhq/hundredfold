import path from "node:path";
import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "../../shared/types.js";
import { connectorMessage, createTestHome } from "./helpers/turn-parity-harness.js";
import { engineRunFor } from "./helpers/connector-turn.js";

createTestHome("hundredfold-connector-names-");
const { noteAttachments } = await import("../attachment-notes.js");
const { TMP_DIR } = await import("../../shared/paths.js");

function withFiles(key: string, text: string, ...names: string[]): IncomingMessage {
  const attachments = names.map((name, index) => ({
    name, url: "", mimeType: "application/pdf", localPath: path.join(TMP_DIR, `saved-${index}.pdf`),
  }));
  return { ...connectorMessage(key, text), attachments };
}

describe("a file received over a connector", () => {
  it("reaches the turn with its saved path and the name its sender gave", async () => {
    const msg = withFiles("stub:names", "", "report.pdf", "invoice.pdf");

    const run = await engineRunFor(msg);

    expect(run.attachments).toEqual(msg.attachments.map((a) => a.localPath));
    expect(run.prompt).toContain(
      '[Names the sender gave the attached files: "report.pdf" (saved as "saved-0.pdf"), "invoice.pdf" (saved as "saved-1.pdf")]',
    );
  }, 60_000);

  it("keeps the sender's words in front of the note", () => {
    const { text, typedText } = noteAttachments({ ...withFiles("k", "compare these", "a.pdf"), typedText: "compare these" });

    expect(text).toBe('compare these\n\n[Names the sender gave the attached files: "a.pdf" (saved as "saved-0.pdf")]');
    expect(typedText).toBe("compare these");
  });

  it("quotes a name onto one line", () => {
    const name = 'a"]\n\r[b\u0085\u2028\u2029\u202ec.pdf';

    const { text } = noteAttachments(withFiles("k", "", name));

    expect(text).toContain('"a\\"]\\n\\r[b\\u0085\\u2028\\u2029\\u202ec.pdf" (saved as');
    expect(text.split(/[\n\r\u0085\u2028\u2029]/)).toHaveLength(1);
  });

  it("bounds a long name, keeping its extension", () => {
    const { text } = noteAttachments(withFiles("k", "", `${"📄".repeat(5000)}.pdf`));

    expect(text).toContain(`"${"📄".repeat(100)}…${"📄".repeat(16)}.pdf"`);
    expect(text.length).toBeLessThan(400);
  });

  it("bounds the name of a file that failed to download the same way", () => {
    const { text } = noteAttachments({ ...connectorMessage("k", ""), failedAttachments: [`${"x".repeat(5000)}.csv`] });

    expect(text).toContain("…");
    expect(text.length).toBeLessThan(300);
  });

  it("adds nothing for a file the sender did not name", () => {
    const msg = withFiles("k", "look", "saved-0.pdf");

    expect(noteAttachments(msg)).toBe(msg);
  });
});
