/** Telegram's typing indicator expires after about five seconds. */
const REFRESH_MS = 4_000;

type Timer = ReturnType<typeof setInterval>;

/** The typing indicator of each chat. */
export interface Typing {
  set(chat: string, turn: string, typing: boolean): Promise<void>;
  /** The turn is over, however it ended: one that was stopped or reset never says that it has stopped typing. */
  turnEnded(chat: string, turn: string): void;
  clear(): void;
}

/** For a chat with one session, whose turns come one after another: whatever was said last holds. */
export class ChatTyping implements Typing {
  private readonly timers = new Map<string, Timer>();

  constructor(private readonly show: (chat: string) => Promise<unknown>) {}

  async set(chat: string, _turn: string, typing: boolean): Promise<void> {
    this.turnEnded(chat);
    if (!typing) return;
    try {
      await this.show(chat);
      this.timers.set(chat, setInterval(() => void this.show(chat).catch(() => undefined), REFRESH_MS));
    } catch {
      // Non-fatal: the chat shows no indicator.
    }
  }

  turnEnded(chat: string): void {
    clearInterval(this.timers.get(chat));
    this.timers.delete(chat);
  }

  clear(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }
}

/**
 * For a chat where several employees can be working at once: it stays up while any of their turns is, and nothing is left
 * running once all of them have ended.
 */
export class TurnTyping implements Typing {
  private readonly chats = new Map<string, { turns: Set<string>; timer: Timer }>();

  constructor(private readonly show: (chat: string) => Promise<unknown>) {}

  async set(chat: string, turn: string, typing: boolean): Promise<void> {
    if (!typing) return this.turnEnded(chat, turn);
    const up = this.chats.get(chat);
    if (up) {
      up.turns.add(turn);
      return;
    }
    // Kept before anything is awaited, so a turn that starts or ends meanwhile finds it. A refused action is not an error.
    const ping = () => Promise.resolve(this.show(chat)).catch(() => undefined);
    this.chats.set(chat, { turns: new Set([turn]), timer: setInterval(ping, REFRESH_MS) });
    await ping();
  }

  turnEnded(chat: string, turn: string): void {
    const up = this.chats.get(chat);
    up?.turns.delete(turn);
    if (up && up.turns.size === 0) this.end(chat);
  }

  clear(): void {
    for (const chat of [...this.chats.keys()]) this.end(chat);
  }

  private end(chat: string): void {
    clearInterval(this.chats.get(chat)?.timer);
    this.chats.delete(chat);
  }
}
