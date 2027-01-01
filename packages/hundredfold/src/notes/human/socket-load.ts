/**
 * What one person's pages may have the gateway hold, all of them together: what they have sent and not been answered,
 * past which they are read no further, and what they have been sent and not read, past which the furthest behind go.
 */
import type { WebSocket } from "ws"

const MAX_UNANSWERED_BYTES = 16 * 1024 * 1024
const MAX_UNANSWERED = 256
/** Room for several large notes on their way to one person at once. */
export const MAX_UNSENT_BYTES = 64 * 1024 * 1024

export interface Loading {
  /** The person the page is counted against. */
  readonly writer: string
  readonly ws: WebSocket
}

export class Load {
  private readonly asked = new Map<string, { count: number; bytes: number }>()
  /** Ended for what they held, which they let go of a moment later. */
  private readonly ended = new WeakSet<WebSocket>()

  constructor(private readonly pages: () => Iterable<Loading>) {}

  private of(writer: string): WebSocket[] {
    return [...this.pages()].filter((page) => page.writer === writer).map((page) => page.ws)
  }

  private ahead(writer: string): boolean {
    const { count, bytes } = this.asked.get(writer) ?? { count: 0, bytes: 0 }
    return count > MAX_UNANSWERED || bytes > MAX_UNANSWERED_BYTES
  }

  /**
   * Counts one thing a page has asked until what is returned is called, which it is whether or not the page is still
   * there by then: what it sent is held until it is answered.
   */
  take({ writer, ws }: Loading, bytes: number): () => void {
    const held = this.asked.get(writer) ?? { count: 0, bytes: 0 }
    this.asked.set(writer, held)
    held.count++
    held.bytes += bytes
    if (this.ahead(writer)) ws.pause()
    return () => {
      held.count--
      held.bytes -= bytes
      if (!held.count) this.asked.delete(writer)
      if (!this.ahead(writer)) for (const one of this.of(writer)) if (one.isPaused) one.resume()
    }
  }

  /** Before more is sent to one of theirs: ends those furthest behind until the rest hold no more than they may. */
  lighten(writer: string): void {
    const held = this.of(writer).filter((ws) => !this.ended.has(ws))
    let total = held.reduce((sum, ws) => sum + ws.bufferedAmount, 0)
    if (total <= MAX_UNSENT_BYTES) return
    for (const ws of held.sort((a, b) => b.bufferedAmount - a.bufferedAmount)) {
      if (total <= MAX_UNSENT_BYTES) break
      total -= ws.bufferedAmount
      this.ended.add(ws)
      ws.terminate()
    }
  }
}
