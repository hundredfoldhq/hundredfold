import fs from "node:fs";
import path from "node:path";

/** The knowledge file and the cron job the read verbs go looking for. The job
 *  carries a prompt on purpose: the read tier has to withhold it. */
export function seedProbeHome(home: string): void {
  fs.mkdirSync(path.join(home, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(home, "knowledge", "birds.md"), "# Birds\n\nThe kestrel hunts by hovering.\n");

  fs.mkdirSync(path.join(home, "cron", "runs"), { recursive: true });
  fs.writeFileSync(
    path.join(home, "cron", "jobs.json"),
    JSON.stringify([
      {
        id: "digest",
        name: "Daily digest",
        enabled: true,
        schedule: "0 9 * * *",
        timezone: "UTC",
        employee: "a-lead",
        prompt: "summarise yesterday",
      },
    ]),
  );
  fs.writeFileSync(
    path.join(home, "cron", "runs", "digest.jsonl"),
    `${JSON.stringify({ id: "run-9", jobId: "digest", status: "success", durationMs: 1200, prompt: "summarise yesterday" })}\n`,
  );
}
