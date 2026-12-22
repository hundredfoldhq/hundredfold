import type { SearchFromWorker, SearchToWorker } from "./search-protocol.js";

/** A search the worker has not yet said is over. */
interface Tracked {
  /** None once the gateway has stopped waiting for the answer. */
  answer: ((json: string | null) => void) | null;
  deadline: ReturnType<typeof setTimeout>;
}

/**
 * The gateway's side of one worker's searches. Every one settles, with null when there is no answer to use. A search has
 * a call's deadline too, which runs until the worker says it has ended, however long ago the gateway stopped waiting:
 * one that never ends would otherwise hold its worker.
 */
export class PendingSearches {
  private readonly pending = new Map<number, Tracked>();
  private next = 1;

  constructor(
    private readonly post: (message: SearchToWorker) => void,
    private readonly ready: Promise<void>,
    private readonly deadlineMs: number,
    private readonly overdue: () => void,
  ) {}

  ask(query: string, signal: AbortSignal): Promise<string | null> {
    if (signal.aborted) return Promise.resolve(null);
    const searchId = this.next++;
    return new Promise((resolve) => {
      let sent = false;
      const abort = () => {
        if (sent) this.post({ type: "search-abort", searchId });
        this.answerCaller(searchId, null);
      };
      const answer = (json: string | null) => {
        signal.removeEventListener("abort", abort);
        resolve(json);
      };
      // Counted from here, so that an app which never finishes loading is ended, as for a call.
      this.pending.set(searchId, { answer, deadline: setTimeout(this.overdue, this.deadlineMs) });
      signal.addEventListener("abort", abort, { once: true });
      // Once the app has loaded, if anyone is still waiting by then.
      void this.ready.then(() => {
        const tracked = this.pending.get(searchId);
        if (!tracked) return;
        if (!tracked.answer) return this.forget(searchId);
        sent = true;
        this.post({ type: "search", searchId, query });
      });
    });
  }

  /** The worker says the search has ended. */
  answer({ searchId, json }: SearchFromWorker): void {
    this.answerCaller(searchId, json ?? null);
    this.forget(searchId);
  }

  /** The worker has ended. */
  end(): void {
    for (const searchId of [...this.pending.keys()]) {
      this.answerCaller(searchId, null);
      this.forget(searchId);
    }
  }

  private answerCaller(searchId: number, json: string | null): void {
    const tracked = this.pending.get(searchId);
    const answer = tracked?.answer;
    if (!tracked || !answer) return;
    tracked.answer = null;
    answer(json);
  }

  private forget(searchId: number): void {
    clearTimeout(this.pending.get(searchId)?.deadline);
    this.pending.delete(searchId);
  }
}
