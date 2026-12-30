/** One part of an album, as far as deciding who the album is for. */
export interface AlbumPart {
  messageId: number;
  /** What was typed on this part. */
  addressText?: string;
  /** The employee whose message this part replies to. */
  answers?: string;
  /** Whether who sent the message this part replies to could be looked up. Absent when it replies to none. */
  lookup?: Lookup;
}

export type Lookup = "done" | "failed";

/** Who the album is for, as far as its parts say. */
export interface Album {
  /** The caption that addresses the album: the earliest that starts with `@`. */
  addressText?: string;
  answers?: string;
  /** Every part replies to the same message, so one that could be looked up answers for the rest. */
  lookup?: Lookup;
}

/** How long after its last part an album's answer still holds for one arriving late. */
const KEPT_MS = 60_000;

function read(parts: AlbumPart[]): Album {
  const inOrder = [...parts].sort((a, b) => a.messageId - b.messageId);
  return {
    addressText: inOrder.find((part) => part.addressText?.trimStart().startsWith("@"))?.addressText,
    answers: inOrder.find((part) => part.answers)?.answers,
    lookup: inOrder.find((part) => part.lookup === "done")?.lookup ?? inOrder.find((part) => part.lookup)?.lookup,
  };
}

/**
 * Telegram sends an album as separate messages and puts its caption on only one of them, so each part is held until no
 * further part has arrived for a moment, then told what the whole album says.
 */
export class AlbumGate {
  private readonly waiting = new Map<string, { parts: AlbumPart[]; releases: Array<(album: Album) => void>; timer?: ReturnType<typeof setTimeout> }>();
  private readonly told = new Map<string, { album: Album; at: number }>();

  constructor(private readonly quietMs = 1_000) {}

  /** Call as the part arrives, before anything is awaited for it. */
  join(key: string, part: AlbumPart): Promise<Album> {
    for (const [other, { at }] of this.told) if (Date.now() - at > KEPT_MS) this.told.delete(other);
    const earlier = this.told.get(key);
    if (earlier) {
      // Too late to be waited for: it follows the album, and adds only what the album had not said.
      const own = read([part]);
      const { addressText, answers, lookup } = earlier.album;
      const album = { addressText: addressText ?? own.addressText, answers: answers ?? own.answers, lookup: lookup ?? own.lookup };
      this.told.set(key, { album, at: Date.now() });
      return Promise.resolve(album);
    }
    const held = this.waiting.get(key) ?? { parts: [], releases: [] };
    this.waiting.set(key, held);
    held.parts.push(part);
    const answer = new Promise<Album>((resolve) => held.releases.push(resolve));
    clearTimeout(held.timer);
    held.timer = setTimeout(() => {
      this.waiting.delete(key);
      const album = read(held.parts);
      this.told.set(key, { album, at: Date.now() });
      for (const release of held.releases) release(album);
    }, this.quietMs);
    return answer;
  }
}
