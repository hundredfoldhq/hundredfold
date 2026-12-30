/** One part of an album, as far as deciding who the album is for. */
export interface AlbumPart {
  messageId: number;
  /** What was typed on this part. */
  addressText?: string;
  /** The employee whose message this part replies to. */
  answers?: string;
}

export interface Album {
  /** Whether this part is the album's first, the one that speaks for it where something is said once. */
  first: boolean;
  /** The caption that addresses the album: the earliest that starts with `@`. */
  addressText?: string;
  answers?: string;
}

/**
 * Telegram sends an album as separate messages and puts its caption on only one of them, so each part is held until no
 * further part has arrived for a moment, then told what the whole album says.
 */
export class AlbumGate {
  private readonly albums = new Map<string, { parts: AlbumPart[]; waiting: Array<() => void>; timer?: ReturnType<typeof setTimeout> }>();

  constructor(private readonly quietMs = 1_000) {}

  /** Call as the part arrives, before anything is awaited for it. */
  join(key: string, part: AlbumPart): Promise<Album> {
    const album = this.albums.get(key) ?? { parts: [], waiting: [] };
    this.albums.set(key, album);
    album.parts.push(part);
    const answer = new Promise<Album>((resolve) => {
      album.waiting.push(() => {
        const parts = [...album.parts].sort((a, b) => a.messageId - b.messageId);
        resolve({
          first: parts[0]!.messageId === part.messageId,
          addressText: parts.find((p) => p.addressText?.trimStart().startsWith("@"))?.addressText,
          answers: parts.find((p) => p.answers)?.answers,
        });
      });
    });
    clearTimeout(album.timer);
    album.timer = setTimeout(() => {
      this.albums.delete(key);
      for (const release of album.waiting) release();
    }, this.quietMs);
    return answer;
  }
}
