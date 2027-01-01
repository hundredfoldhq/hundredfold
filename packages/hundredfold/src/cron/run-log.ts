import fs from "node:fs";
import path from "node:path";
import { CRON_RUNS } from "../shared/paths.js";

/** Whether a job's run history already has an entry for this session key. Reads the whole file: for the rare look at boot. */
export function hasRunLogEntry(jobId: string, sessionKey: string): boolean {
  try {
    return fs.readFileSync(path.join(CRON_RUNS, `${jobId}.jsonl`), "utf-8").includes(`"sessionKey":${JSON.stringify(sessionKey)}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}
