// One process of host-state-processes.test.ts, on the built package:
//   node host-state-worker.mjs open <folder> <epoch ms to start at> | switch <state folder> <gateway>
import fs from "node:fs";
import path from "node:path";

const state = await import(new URL("../../../dist/src/work-grants/host-state.js", import.meta.url));
const [mode, dir, last] = process.argv.slice(2);

/** Opens ten new databases, each at the same moment as the other processes do, and gives the ids it saw. */
function open() {
  return Array.from({ length: 10 }, (_, round) => {
    const wait = Number(last) + round * 60 - Date.now();
    if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    const database = state.openGrantsDb(path.join(dir, String(round)));
    state.nextNumber(database, "revision");
    const [id] = state.currentCursor(database).split(":");
    database.close();
    return id;
  });
}

/** Turns this gateway on and off, and counts the times another process left session.env not matching the policies. */
function switchOnAndOff() {
  const policy = { version: 1, backend: "enforced", sessionCpus: 2 };
  let wrong = 0;
  for (let round = 0; round < 60; round++) {
    for (const on of [true, false]) {
      state.withPoliciesLocked(dir, () => {
        if (fs.existsSync(state.sessionEnvPath(dir)) !== state.readPolicies(dir).size > 0) wrong++;
        if (on) state.writePolicy(dir, last, policy);
        else state.removePolicy(dir, last);
        state.refreshSessionEnv(dir, 8, null);
      });
    }
  }
  return wrong;
}

process.stdout.write(String(mode === "open" ? open() : switchOnAndOff()));
