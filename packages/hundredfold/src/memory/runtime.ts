/** The one memory service the gateway uses, and the state of what it runs on. */
import type { MemoryBackendState } from "./backend/types.js";
import { createMemoryService, type MemoryService } from "./service.js";

let service: MemoryService | null = null;

export function memoryService(): MemoryService {
  return (service ??= createMemoryService({ backend: () => null }));
}

export function memoryStatus(): { state: MemoryBackendState; error: string | null; pendingJobs: number; oldestPendingAt: string | null } {
  return { state: "down", error: null, pendingJobs: 0, oldestPendingAt: null };
}
