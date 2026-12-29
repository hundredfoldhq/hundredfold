/**
 * TEMPORARY sample replies for the web stream to build against, until the host loop and tables stand behind the
 * routes. Removed before this branch is reviewed.
 */
import type { WorkGrantsSource } from "./api.js";
import type { WorkGrant, WorkGrantLoad, WorkGrantNumbers } from "./wire.js";

const iso = (ms: number): string => new Date(ms).toISOString();
const MINUTE = 60_000;

const EFFECTIVE: WorkGrantNumbers = {
  backend: "enforced", grantCpus: 32, grantSize: 8, sessionCpus: 4, sessionsCpus: 12, containerCpus: 12,
  atOnce: null, waitMinutes: 25, runMinutes: 60, command: null,
};

function grant(now: number, id: string, command: string, at: { state: WorkGrant["state"]; minutesAgo: number; place?: number }): WorkGrant {
  const { state, minutesAgo, place = null } = at;
  const started = state === "queued" ? null : iso(now - (minutesAgo - 1) * MINUTE);
  const ended = state === "finished" || state === "failed" ? iso(now - MINUTE) : null;
  return {
    id, host: "local", mine: true, command, cwd: "/work/brightline", session: `sample-${id}`, sessionTitle: "Export retries",
    employee: "developer", todo: "PLT-214", cpusAsked: 8, cpus: state === "queued" ? null : 8, backend: "enforced", state,
    askedAt: iso(now - minutesAgo * MINUTE), startedAt: started, endedAt: ended,
    exitCode: ended ? Number(state === "failed") : null, cpuMs: ended ? 118_000 : null, reason: null, place,
  };
}

const loadAt = (step: number): WorkGrantLoad => ({
  grants: 8 * (step % 5), sessions: 3 + (step % 4), containers: step % 3, other: 2,
});

export const sampleWorkGrantsSource: WorkGrantsSource = {
  report(host) {
    if (host !== "local") return undefined;
    const now = Date.now();
    return {
      state: "ready", reason: null, cpus: 64, effective: EFFECTIVE, gateways: 1, containersLimited: false, uncovered: 1,
      sampledAt: iso(now), now: loadAt(3),
      running: [grant(now, "00000000000000a1", "pnpm test", { state: "running", minutesAgo: 6 }), grant(now, "00000000000000a2", "cargo build", { state: "running", minutesAgo: 3 })],
      waiting: [grant(now, "00000000000000a3", "tsc -b", { state: "queued", minutesAgo: 2, place: 1 }), grant(now, "00000000000000a4", "pnpm lint", { state: "queued", minutesAgo: 1, place: 2 })],
    };
  },
  history({ from, to, stepMs }, hosts) {
    const steps = Array.from({ length: Math.floor((to - from) / stepMs) }, (_, index) => index).filter((step) => step % 40 < 34);
    return hosts.filter((host) => host === "local").map((host) => ({
      host,
      load: steps.map((step) => ({ at: iso(from + step * stepMs), ...loadAt(step) })),
      counts: steps.map((step) => ({ at: iso(from + step * stepMs), running: step % 5, waiting: step % 3 })),
      grants: [grant(to, "00000000000000b1", "pnpm build", { state: "finished", minutesAgo: 20 }), grant(to, "00000000000000b2", "pytest", { state: "failed", minutesAgo: 12 })],
    }));
  },
  cancel: async () => ({ ok: true }),
  check: async () => ({
    ok: true,
    check: {
      ok: true, backend: "enforced", cpus: 64,
      items: [
        { id: "limits-hold", ok: true, detail: "A scope started and its limit read back.", fix: null },
        { id: "containers-limited", ok: false, detail: "Containers are not limited.", fix: { admin: true, commands: ["sudo true"], note: "Sample step." } },
      ],
    },
  }),
};
