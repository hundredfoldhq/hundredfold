/** `text` cut to at most `max` UTF-8 bytes, marked where it was cut. */
export function clipToBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  const marker = " […clipped]";
  let clipped = Buffer.from(text).subarray(0, max - Buffer.byteLength(marker)).toString("utf8");
  // A cut through a multi-byte character decodes to U+FFFD; drop it.
  clipped = clipped.replace(/\uFFFD$/, "");
  return `${clipped}${marker}`;
}

/** `text` cut to about `max` UTF-8 bytes by leaving out its middle, for text whose end says as much as its start: a path, a command, a command's output. */
export function clipMiddleToBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  const marker = " […clipped] ";
  const room = max - Buffer.byteLength(marker);
  // Text cut to a length in characters can end on half an emoji, which would encode as U+FFFD; drop it.
  const bytes = Buffer.from(text.replace(/\p{Surrogate}/gu, ""));
  const start = bytes.subarray(0, Math.floor(room / 3)).toString("utf8").replace(/\uFFFD$/, "");
  const end = bytes.subarray(bytes.length - Math.ceil((room * 2) / 3)).toString("utf8").replace(/^\uFFFD+/, "");
  return `${start}${marker}${end}`;
}
