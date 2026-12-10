import { describe, expect, it } from "vitest";
import { TOOL_IMAGES_MAX, TOOL_IMAGE_BYTES_MAX, extractToolImages, sniffImageMime } from "../tool-images.js";
import { toolEndParts, toolOutputText } from "../tool-detail.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("rest-of-the-png")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jfif")]);
const GIF = Buffer.from("GIF89a-bytes");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const b64 = (bytes: Buffer) => bytes.toString("base64");

describe("extractToolImages", () => {
  it("finds an Anthropic image block inside a result's content list (how an MCP screenshot tool answers in Claude Code)", () => {
    const result = [
      { type: "text", text: "Captured screenshot" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: b64(PNG) } },
    ];
    expect(extractToolImages(result)).toEqual([{ mimeType: "image/png", data: b64(PNG) }]);
  });

  it("finds Claude Code's own answer to a Read of an image file", () => {
    const result = { type: "image", file: { base64: b64(JPEG), type: "image/jpeg", originalSize: 12, dimensions: { originalWidth: 1, originalHeight: 1 } } };
    expect(extractToolImages(result)).toEqual([{ mimeType: "image/jpeg", data: b64(JPEG) }]);
  });

  it("finds a raw MCP content item and an ACP content wrapper", () => {
    expect(extractToolImages({ content: [{ type: "image", data: b64(GIF), mimeType: "image/gif" }] })).toHaveLength(1);
    expect(extractToolImages([{ type: "content", content: { type: "image", data: b64(WEBP), mimeType: "image/webp" } }])).toEqual([{ mimeType: "image/webp", data: b64(WEBP) }]);
  });

  it("finds data: URLs on a file attachment and on an input_image or image_url part", () => {
    const url = `data:image/png;base64,${b64(PNG)}`;
    expect(extractToolImages([{ type: "file", mime: "image/png", url, filename: "a.png" }])).toHaveLength(1);
    expect(extractToolImages([{ type: "input_image", image_url: url }])).toHaveLength(1);
    expect(extractToolImages([{ type: "image_url", image_url: { url } }])).toHaveLength(1);
  });

  it("goes by the bytes, not the declared type", () => {
    // Declared PNG, but the bytes are an SVG and an HTML page: neither is a picture we serve.
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const html = Buffer.from("<!doctype html><script>alert(1)</script>");
    expect(extractToolImages([
      { type: "image", data: b64(svg), mimeType: "image/png" },
      { type: "image", data: b64(html), mimeType: "image/png" },
    ])).toEqual([]);
    // Declared JPEG, bytes are a PNG: it is stored as the PNG it is.
    expect(extractToolImages([{ type: "image", data: b64(PNG), mimeType: "image/jpeg" }])[0]?.mimeType).toBe("image/png");
  });

  it("never fetches or follows an address: a remote image URL is ignored", () => {
    expect(extractToolImages([{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }])).toEqual([]);
    expect(extractToolImages([{ type: "file", mime: "image/png", url: "file:///etc/passwd" }])).toEqual([]);
  });

  it("keeps at most TOOL_IMAGES_MAX pictures and none past the byte cap", () => {
    const many = Array.from({ length: TOOL_IMAGES_MAX + 3 }, () => ({ type: "image", data: b64(PNG), mimeType: "image/png" }));
    expect(extractToolImages(many)).toHaveLength(TOOL_IMAGES_MAX);
    const huge = Buffer.concat([PNG, Buffer.alloc(TOOL_IMAGE_BYTES_MAX)]);
    expect(extractToolImages([{ type: "image", data: b64(huge), mimeType: "image/png" }])).toEqual([]);
  });

  it("returns nothing for results that carry no picture", () => {
    expect(extractToolImages("plain text")).toEqual([]);
    expect(extractToolImages(undefined)).toEqual([]);
    expect(extractToolImages({ stdout: "ok", stderr: "" })).toEqual([]);
    expect(extractToolImages([{ type: "text", text: "data:image/png;base64,AAAA" }])).toEqual([]);
  });

  it("does not walk a result forever", () => {
    let nested: unknown = { type: "image", data: b64(PNG) };
    for (let i = 0; i < 40; i++) nested = { content: [nested] };
    expect(extractToolImages(nested)).toEqual([]);
  });
});

describe("sniffImageMime", () => {
  it("names the four formats and nothing else", () => {
    expect([PNG, JPEG, GIF, WEBP].map((bytes) => sniffImageMime(bytes))).toEqual(["image/png", "image/jpeg", "image/gif", "image/webp"]);
    expect(sniffImageMime(Buffer.from("<svg/>"))).toBeUndefined();
    expect(sniffImageMime(Buffer.alloc(0))).toBeUndefined();
  });
});

describe("a picture's result as a card's output", () => {
  it("is not printed as base64 text", () => {
    const read = { type: "image", file: { base64: b64(PNG), type: "image/png", originalSize: 20 } };
    expect(toolOutputText(read)).toBe("");
    const parts = toolEndParts({ input: { file_path: "/a.png" }, output: read });
    expect(parts.toolDetail?.output).toBeUndefined();
    expect(JSON.stringify(parts)).not.toContain(b64(PNG));
  });

  it("keeps the text of an image record that carries no bytes to show (a remote URL, a description)", () => {
    const parts = toolEndParts({ input: {}, output: { type: "image", url: "https://example.com/a.png", description: "chart" }, isError: false });
    expect(parts.toolDetail?.output).toContain("chart");
  });

  it("keeps a screenshot tool's text and drops its picture from the text", () => {
    const shot = [{ type: "text", text: "Captured" }, { type: "image", source: { type: "base64", media_type: "image/png", data: b64(PNG) } }];
    expect(toolOutputText(shot)).toBe("Captured");
  });
});
