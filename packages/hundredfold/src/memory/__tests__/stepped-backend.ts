/** The in-memory backend, with calls that can be held just before they act or just after, and made to fail. */
import type { MemoryBackend } from "../backend/types.js";
import { InMemoryBackend } from "../test-support/in-memory-backend.js";

export interface Hold {
  /** How many calls have reached it. */
  arrived(): number;
  /** Let the oldest held call go on. */
  releaseOne(): void;
  /** Let every held call go on, and hold no more. */
  release(): void;
}

type Method = Exclude<keyof MemoryBackend, "check">;
type When = "before" | "after";

export class SteppedBackend extends InMemoryBackend {
  /** Methods that throw, as a backend that answers its check but not them. */
  readonly failing = new Set<Method>();
  private readonly holds = new Map<string, () => Promise<void>>();
  private readonly releases: Array<() => void> = [];

  hold(method: Method, when: When = "before"): Hold {
    const held: Array<() => void> = [];
    let arrived = 0;
    const key = `${when} ${method}`;
    this.holds.set(key, () => {
      arrived += 1;
      return new Promise<void>((resolve) => held.push(resolve));
    });
    const release = (): void => {
      this.holds.delete(key);
      while (held.length > 0) held.shift()!();
    };
    this.releases.push(release);
    return { arrived: () => arrived, releaseOne: () => held.shift()?.(), release };
  }

  /** Let everything held go on, as a test that failed midway must before anything waits for it to end. */
  releaseAll(): void {
    for (const release of this.releases.splice(0)) release();
  }

  private async step<T>(method: Method, act: () => Promise<T>): Promise<T> {
    await this.holds.get(`before ${method}`)?.();
    if (this.failing.has(method)) throw new Error(`${method} failed`);
    const result = await act();
    await this.holds.get(`after ${method}`)?.();
    return result;
  }

  override put(namespace: string, entryId: string, text: string): Promise<string> {
    return this.step("put", () => super.put(namespace, entryId, text));
  }

  override replace(ref: string, text: string): Promise<boolean> {
    return this.step("replace", () => super.replace(ref, text));
  }

  override search(namespace: string, query: string, limit: number): ReturnType<MemoryBackend["search"]> {
    return this.step("search", () => super.search(namespace, query, limit));
  }

  override remove(ref: string): Promise<void> {
    return this.step("remove", () => super.remove(ref));
  }
}
