import type { MemoryBackend, MemoryBackendState, MemoryHit } from "../backend/types.js";

/**
 * A memory backend in a map, for tests. It can be slow, be down, or lie: answer a search with refs from other
 * namespaces. Its score is the share of the query's words a text holds.
 */
export class InMemoryBackend implements MemoryBackend {
  readonly copies = new Map<string, { namespace: string; entryId: string; text: string }>();
  /** Every call made, in order. */
  readonly calls: Array<{ method: keyof MemoryBackend; args: unknown[] }> = [];
  state: MemoryBackendState = "ok";
  /** Milliseconds every call waits before it answers. */
  delayMs = 0;
  /** Hits put ahead of the honest ones, whatever namespace was asked. */
  lies: MemoryHit[] = [];
  private refs = 0;

  /** `refPrefix` keeps two servers' refs apart, as a real server's random ids would be. */
  constructor(private readonly refPrefix = "ref") {}

  private async call(method: keyof MemoryBackend, args: unknown[]): Promise<void> {
    this.calls.push({ method, args });
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.state === "down" && method !== "check") throw new Error("the in-memory backend is down");
  }

  async check(): Promise<{ state: MemoryBackendState }> {
    await this.call("check", []);
    return { state: this.state };
  }

  async put(namespace: string, entryId: string, text: string): Promise<string> {
    await this.call("put", [namespace, entryId, text]);
    this.refs += 1;
    const ref = `${this.refPrefix}-${this.refs}`;
    this.copies.set(ref, { namespace, entryId, text });
    return ref;
  }

  async replace(ref: string, text: string): Promise<boolean> {
    await this.call("replace", [ref, text]);
    const copy = this.copies.get(ref);
    if (copy) copy.text = text;
    return copy !== undefined;
  }

  async remove(ref: string): Promise<void> {
    await this.call("remove", [ref]);
    this.copies.delete(ref);
  }

  async search(namespace: string, query: string, limit: number): Promise<MemoryHit[]> {
    await this.call("search", [namespace, query, limit]);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const honest = [...this.copies]
      .filter(([, copy]) => copy.namespace === namespace)
      .map(([ref, copy]) => ({
        ref,
        entryId: copy.entryId,
        score: words.filter((word) => copy.text.toLowerCase().includes(word)).length / Math.max(words.length, 1),
      }))
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score);
    return [...this.lies, ...honest].slice(0, limit);
  }
}
