import type { HeldViolation } from "./failure.js";

/**
 * Where a hold failure found away from the engine's own process reaches the turn that runs it: the hook the engine
 * waits for refused its message (the gateway's tools did not come), or the proxy refused a request.
 */
type Listener = (violation: Pick<HeldViolation, "kind" | "reason">) => void;

class HeldEvents {
  private readonly listeners = new Map<string, Set<Listener>>();

  /** Listens for the violations of one session until the returned function is called. */
  listen(sessionId: string, listener: Listener): () => void {
    const set = this.listeners.get(sessionId) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(sessionId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(sessionId);
    };
  }

  violation(sessionId: string, violation: Pick<HeldViolation, "kind" | "reason">): void {
    for (const listener of [...(this.listeners.get(sessionId) ?? [])]) listener(violation);
  }
}

export const heldEvents = new HeldEvents();
