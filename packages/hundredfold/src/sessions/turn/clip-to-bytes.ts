/** `text` cut to at most `max` UTF-8 bytes, marked where it was cut. */
export function clipToBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  const marker = " […clipped]";
  let clipped = Buffer.from(text).subarray(0, max - Buffer.byteLength(marker)).toString("utf8");
  // A cut through a multi-byte character decodes to U+FFFD; drop it.
  clipped = clipped.replace(/\uFFFD$/, "");
  return `${clipped}${marker}`;
}
