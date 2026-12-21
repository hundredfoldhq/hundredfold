import type { SearchFromWorker, SearchToWorker } from "./search-protocol.js";

/** The gateway's side of one worker's searches. Every one settles, with null when there is no answer to use. */
export class PendingSearches {
  private readonly pending = new Map<number, (json: string | null) => void>();
  private next = 1;

  constructor(
    private readonly post: (message: SearchToWorker) => void,
    private readonly ready: Promise<void>,
  ) {}

  ask(query: string, signal: AbortSignal): Promise<string | null> {
    if (signal.aborted) return Promise.resolve(null);
    const searchId = this.next++;
    return new Promise((resolve) => {
      let sent = false;
      const abort = () => {
        if (sent) this.post({ type: "search-abort", searchId });
        this.settle(searchId, null);
      };
      this.pending.set(searchId, (json) => {
        signal.removeEventListener("abort", abort);
        resolve(json);
      });
      signal.addEventListener("abort", abort, { once: true });
      // Once the app has loaded, if anyone is still waiting by then.
      void this.ready.then(() => {
        if (!this.pending.has(searchId)) return;
        sent = true;
        this.post({ type: "search", searchId, query });
      });
    });
  }

  answer({ searchId, json }: SearchFromWorker): void {
    this.settle(searchId, json ?? null);
  }

  /** The worker has ended. */
  end(): void {
    for (const searchId of [...this.pending.keys()]) this.settle(searchId, null);
  }

  private settle(searchId: number, json: string | null): void {
    const done = this.pending.get(searchId);
    this.pending.delete(searchId);
    done?.(json);
  }
}
