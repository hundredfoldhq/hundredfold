/** What the pages draw, worked out from the record: load and counts over time, and the order of the queue. */
import type { WorkGrantsHistoryWindow } from "./api.js";
import type { LoadSample, StoredGrant } from "./gateway-store.js";
import type { WorkGrantsHostHistory, WorkGrantSample } from "./wire.js";

const cpus = (usedMs: number, intervalMs: number): number => Math.round((usedMs / intervalMs) * 100) / 100;

/** One sample, or several together, in CPUs. */
export function loadOf(samples: readonly LoadSample[]): Omit<WorkGrantSample, "at" | "waiting"> {
  const sum = (pick: (sample: LoadSample) => number) => samples.reduce((total, sample) => total + pick(sample), 0);
  const interval = sum((sample) => sample.intervalMs);
  const containersKnown = samples.some((sample) => sample.containersMs !== null);
  return {
    grants: cpus(sum((sample) => sample.grantsMs), interval),
    sessions: cpus(sum((sample) => sample.sessionsMs), interval),
    containers: containersKnown ? cpus(sum((sample) => sample.containersMs ?? 0), interval) : null,
    other: cpus(sum((sample) => sample.otherMs), interval),
  };
}

interface Span {
  from: number;
  to: number;
}

/** The most spans open at one moment of `[from, to)`. */
function peak(spans: readonly Span[], from: number, to: number): number {
  const moments = [from, ...spans.map((span) => span.from).filter((start) => start > from && start < to)];
  return Math.max(...moments.map((at) => spans.filter((span) => span.from <= at && at < span.to).length));
}

function spansOf(grants: readonly StoredGrant[], seenUntil: number): { running: Span[]; waiting: Span[] } {
  // An open grant is known to be so up to and including the last time the host was heard from.
  const end = (grant: StoredGrant) => grant.endedAt ?? seenUntil + 1;
  return {
    running: grants.filter((grant) => grant.startedAt !== null).map((grant) => ({ from: grant.startedAt!, to: end(grant) })),
    waiting: grants.map((grant) => ({ from: grant.askedAt, to: grant.startedAt ?? end(grant) })),
  };
}

/** A point for each step that was measured; a step that was not is left out, never a zero. */
function steps(samples: readonly LoadSample[], { from, stepMs }: WorkGrantsHistoryWindow): Array<{ at: number; samples: LoadSample[] }> {
  const buckets = new Map<number, LoadSample[]>();
  for (const sample of samples) {
    const at = from + Math.floor((sample.atMs - from) / stepMs) * stepMs;
    buckets.set(at, [...(buckets.get(at) ?? []), sample]);
  }
  return [...buckets].map(([at, bucket]) => ({ at, samples: bucket }));
}

export function hostSeries(
  data: { samples: readonly LoadSample[]; grants: readonly StoredGrant[]; seenUntil: number; measured: boolean },
  window: WorkGrantsHistoryWindow,
): Pick<WorkGrantsHostHistory, "load" | "counts"> {
  const points = steps(data.samples, window);
  const { running, waiting } = spansOf(data.grants, data.seenUntil);
  return {
    load: data.measured ? points.map(({ at, samples }) => ({ at, ...loadOf(samples) })) : [],
    counts: points.map(({ at }) => ({ at, running: peak(running, at, at + window.stepMs), waiting: peak(waiting, at, at + window.stepMs) })),
  };
}

const AGED_MS = 600_000;

/**
 * The place of each waiting grant, from 1, in the host's admission order (contracts/host.md, "Admission"): those that
 * waited ten minutes, then those of sessions with nothing running, then the rest, each by who asked first.
 */
export function startOrder(open: readonly StoredGrant[], now: number): Map<string, number> {
  const holding = new Set(open.filter((grant) => grant.state === "running").map((grant) => grant.session));
  const rank = (grant: StoredGrant): number => {
    if (now - grant.askedAt >= AGED_MS) return 0;
    return grant.session !== null && holding.has(grant.session) ? 2 : 1;
  };
  const queued = open.filter((grant) => grant.state === "queued").sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
  return new Map(queued.map((grant, index) => [grant.id, index + 1]));
}
