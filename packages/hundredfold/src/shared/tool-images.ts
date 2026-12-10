/**
 * The pictures a tool call returned: a screenshot tool's capture, an image file the
 * agent read. Engines hand a result to the chat in several shapes (an Anthropic content
 * block, an MCP content item, Claude Code's own Read answer, a `data:` URL on a file part);
 * this finds the pictures in any of them and returns their bytes, checked.
 *
 * The bytes never ride a stream event: the session's stream writer stores each picture
 * as a file and puts a reference on the call's detail (see `ToolImageRef`), so the card
 * links to a file the gateway serves to a signed-in reader.
 */

/** One picture found in a tool result, still in memory. Only the stream writer reads it; it is taken off the delta before the delta goes anywhere. */
export interface ToolImage {
  /** What the bytes are, sniffed from them: a declared type is never trusted. */
  mimeType: ToolImageMime;
  /** The picture's bytes, base64. */
  data: string;
}

/** What the card carries for a stored picture, on the call's `meta.tool.images`. */
export type ToolImageRef = {
  /** The gateway path that serves the picture to a signed-in reader. */
  url: string;
  name: string;
  mimeType: ToolImageMime;
  size: number;
};

/** Raster formats a browser shows inline and the gateway serves inline. SVG is left out: it can carry script. */
export const TOOL_IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ToolImageMime = (typeof TOOL_IMAGE_MIMES)[number];

/** The most pictures kept from one call, and the largest of them in bytes. */
export const TOOL_IMAGES_MAX = 4;
export const TOOL_IMAGE_BYTES_MAX = 16 * 1024 * 1024;
/** Containers walked looking for a picture, so a pathological result costs bounded work. */
const WALK_NODES_MAX = 400;
const WALK_DEPTH_MAX = 6;
/** A base64 string longer than this decodes past the byte cap, so it is not decoded to find out. */
const BASE64_CHARS_MAX = Math.ceil((TOOL_IMAGE_BYTES_MAX * 4) / 3) + 8;

export function extensionForImageMime(mime: ToolImageMime): string {
  return mime === "image/jpeg" ? "jpg" : mime.slice("image/".length);
}

/** Each format's magic bytes, as `[offset, bytes]` runs that must all match. */
const SIGNATURES: ReadonlyArray<readonly [ToolImageMime, ReadonlyArray<readonly [number, readonly number[]]>]> = [
  ["image/png", [[0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]]],
  ["image/jpeg", [[0, [0xff, 0xd8, 0xff]]]],
  ["image/gif", [[0, [0x47, 0x49, 0x46, 0x38]], [5, [0x61]]]],
  ["image/webp", [[0, [0x52, 0x49, 0x46, 0x46]], [8, [0x57, 0x45, 0x42, 0x50]]]],
];

function hasRun(bytes: Uint8Array, offset: number, run: readonly number[]): boolean {
  return bytes.length >= offset + run.length && run.every((value, index) => bytes[offset + index] === value);
}

/** The image type the leading bytes say, or undefined when they are not one of ours. */
export function sniffImageMime(bytes: Uint8Array): ToolImageMime | undefined {
  const found = SIGNATURES.find(([, runs]) => runs.every(([offset, run]) => hasRun(bytes, offset, run)));
  // GIF87a and GIF89a differ in one byte, the '7' or '9' at offset 4.
  if (found?.[0] === "image/gif" && bytes[4] !== 0x37 && bytes[4] !== 0x39) return undefined;
  return found?.[0];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** The base64 payload of a `data:` URL, or undefined for anything else (a remote URL is never fetched). */
function dataUrlPayload(url: unknown): string | undefined {
  if (typeof url !== "string" || !url.startsWith("data:")) return undefined;
  const comma = url.indexOf(",");
  if (comma < 0 || !/;base64$/i.test(url.slice(5, comma))) return undefined;
  return url.slice(comma + 1);
}

/** Validate one base64 payload: within the cap, decodable, and bytes of a type we serve. */
function checked(base64: string | undefined): ToolImage | undefined {
  if (!base64 || base64.length > BASE64_CHARS_MAX) return undefined;
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0 || bytes.length > TOOL_IMAGE_BYTES_MAX) return undefined;
  const mimeType = sniffImageMime(bytes);
  return mimeType ? { mimeType, data: base64 } : undefined;
}

const IMAGE_TYPES: ReadonlySet<string> = new Set(["image", "input_image", "output_image", "image_url"]);

/** The payload of an image-typed part, in whichever of the known shapes it uses. */
function imagePartPayload(record: Record<string, unknown>): string | undefined {
  const source = isRecord(record.source) ? record.source : {};
  const file = isRecord(record.file) ? record.file : {};
  const imageUrl = isRecord(record.image_url) ? record.image_url.url : record.image_url;
  // An Anthropic block (`source.data`), an MCP item (`data`), Claude Code's Read answer (`file.base64`),
  // and an OpenAI-style part (a `data:` URL).
  return [text(source.data), text(record.data), text(file.base64), dataUrlPayload(source.url), dataUrlPayload(imageUrl), dataUrlPayload(record.url)]
    .find((candidate) => candidate !== undefined);
}

/** The payload of a file part of an image (opencode's attachment): a `data:` URL under a mime type. */
function imageFilePayload(record: Record<string, unknown>): string | undefined {
  const mime = text(record.mime) ?? text(record.mimeType) ?? text(record.media_type);
  return mime?.startsWith("image/") ? dataUrlPayload(record.url) ?? text(record.data) : undefined;
}

/** The base64 payload an image-shaped record carries, or undefined for a record that is not one. */
function payloadOf(record: Record<string, unknown>): string | undefined {
  const type = text(record.type);
  if (type !== undefined && IMAGE_TYPES.has(type)) return imagePartPayload(record);
  return type === "file" ? imageFilePayload(record) : undefined;
}

/** Keys a result nests its parts under: `content` (MCP, ACP), `result`, `output`, `attachments`, `parts`. */
const NESTING_KEYS = ["content", "result", "output", "attachments", "parts"] as const;

/**
 * The pictures in a tool result, in the order they appear: at most `TOOL_IMAGES_MAX`, each of a
 * type the gateway serves and within the byte cap. A result with none returns an empty list.
 */
export function extractToolImages(output: unknown): ToolImage[] {
  const found: ToolImage[] = [];
  let nodes = 0;
  const walk = (value: unknown, depth: number): void => {
    if (found.length >= TOOL_IMAGES_MAX || nodes++ >= WALK_NODES_MAX || depth > WALK_DEPTH_MAX) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    const own = payloadOf(value);
    if (own !== undefined) {
      const image = checked(own);
      if (image) found.push(image);
      return;
    }
    for (const key of NESTING_KEYS) walk(value[key], depth + 1);
  };
  walk(output, 0);
  return found;
}
