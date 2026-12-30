/** Telegram's typing indicator expires after about five seconds. */
const REFRESH_MS = 4_000;

/**
 * The typing indicator of each chat. Several employees can be working in one chat, so it stays up while any of their turns
 * is, and nothing is left running once all of them have ended.
 */
export class TypingIndicators {
  private readonly chats = new Map<string, { turns: Set<string>; timer: ReturnType<typeof setInterval> }>();

  constructor(private readonly show: (chat: string) => Promise<unknown>) {}

  async set(chat: string, turn: string, typing: boolean): Promise<void> {
    const up = this.chats.get(chat);
    if (!typing) {
      up?.turns.delete(turn);
      if (up && up.turns.size === 0) this.end(chat);
      return;
    }
    if (up) {
      up.turns.add(turn);
      return;
    }
    // Kept before anything is awaited, so a turn that starts or ends meanwhile finds it. A refused action is not an error.
    const ping = () => Promise.resolve(this.show(chat)).catch(() => undefined);
    this.chats.set(chat, { turns: new Set([turn]), timer: setInterval(ping, REFRESH_MS) });
    await ping();
  }

  clear(): void {
    for (const chat of [...this.chats.keys()]) this.end(chat);
  }

  private end(chat: string): void {
    clearInterval(this.chats.get(chat)?.timer);
    this.chats.delete(chat);
  }
}
