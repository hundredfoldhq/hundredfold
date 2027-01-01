/**
 * One configured backend and what its last check said. Nothing is sent through it unless that was `ok`: the check is
 * made at first, every 60 s, and after a call is refused its key or gets no answer. It goes on while the backend is
 * `ok`, because a server restarted without sign-in between two calls fails neither.
 */
import { logger } from "../../shared/logger.js";
import { MemoryBackendError, type MemoryBackend, type MemoryBackendState } from "./types.js";

const CHECK_EVERY_MS = 60_000;

type CheckResult = Awaited<ReturnType<MemoryBackend["check"]>>;

export interface LinkDeps {
  now: () => Date;
  /** Whether this is still the backend the config names. */
  current: (link: BackendLink) => boolean;
  /** Called when a check passes after one failed, the first check included. */
  ready: () => void;
}

export class BackendLink {
  state: MemoryBackendState = "down";
  error: string | null = "not checked yet";
  /** The check in progress, if any. */
  checking: Promise<void> | null = null;
  /** The backend behind the gate. */
  readonly gated: MemoryBackend;
  private checkedAt: number | null = null;
  /** Calls that closed the gate, so that a check begun before one of them is not believed. */
  private faults = 0;
  private failed = true;
  private reported = "";

  constructor(
    private readonly backend: MemoryBackend,
    private readonly deps: LinkDeps,
    /** The key of the server `backend` speaks to (`serverKey`): made with it, so the two cannot differ. */
    readonly server: string,
  ) {
    this.gated = {
      check: () => backend.check(),
      put: (namespace, entryId, text) => this.through(() => backend.put(namespace, entryId, text)),
      replace: (ref, text) => this.through(() => backend.replace(ref, text)),
      remove: (ref) => this.through(() => backend.remove(ref)),
      search: (namespace, query, limit) => this.through(() => backend.search(namespace, query, limit)),
    };
  }

  get open(): boolean {
    return this.state === "ok" && this.deps.current(this);
  }

  /** The check is made again after 60 s, or at once when the clock has gone back. */
  checkIfDue(): void {
    const since = this.checkedAt === null ? null : this.deps.now().getTime() - this.checkedAt;
    if (since === null || since < 0 || since >= CHECK_EVERY_MS) void this.check();
  }

  /** Never rejects: it is mostly left to run by itself. */
  check(): Promise<void> {
    this.checking ??= this.ask()
      .catch((error: unknown) => logger.warn(`memory: the backend's check could not be acted on: ${error instanceof Error ? error.name : "unknown error"}`))
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  /** A backend the config no longer names is asked nothing, so a late failure sends it no further request or key. */
  private async ask(): Promise<void> {
    while (this.deps.current(this)) {
      const before = this.faults;
      this.checkedAt = this.deps.now().getTime();
      const result = await this.backend.check().catch((): CheckResult => ({ state: "down", error: "the check failed" }));
      if (before === this.faults) return this.take(result);
    }
  }

  private take(result: CheckResult): void {
    this.state = result.state;
    this.error = result.state === "ok" ? null : (result.error ?? `the backend is ${result.state}`);
    if (!this.deps.current(this)) return;
    this.report();
    if (result.state !== "ok") this.failed = true;
    else if (this.failed) {
      this.deps.ready();
      // Only once that is done, so that a release that failed is tried again after the next check.
      this.failed = false;
    }
  }

  private report(): void {
    const said = this.error === null ? this.state : `${this.state}: ${this.error}`;
    if (said === this.reported) return;
    this.reported = said;
    const line = `memory: the backend is ${said}`;
    if (this.state === "ok") logger.info(line);
    else logger.warn(line);
  }

  private async through<T>(call: () => Promise<T>): Promise<T> {
    if (!this.open) throw new MemoryBackendError("refused", "the backend is not in use, so nothing was sent");
    try {
      return await call();
    } catch (error) {
      if (error instanceof MemoryBackendError) this.fault(error);
      throw error;
    }
  }

  /** A refused key or no answer shuts the gate until a check passes. */
  private fault({ kind, message }: MemoryBackendError): void {
    if (kind === "refused") return;
    this.faults += 1;
    this.state = kind === "unauthorised" ? "unauthorised" : "down";
    this.error = message;
    void this.check();
  }
}
