/**
 * The administrator's Docker step a check offers for containers that are not limited. Its commands are not written
 * yet, so none is offered: a person is never shown a step that has not been proven.
 */
import type { CheckReport } from "./types.js";

const NOT_WRITTEN = "The administrator's steps for Docker are not written yet.";

export const withDockerStep = (report: CheckReport): CheckReport => ({
  ...report,
  items: report.items.map((item) => (item.id === "containers-limited" && !item.ok
    ? { ...item, fix: { admin: true, commands: [], note: NOT_WRITTEN } }
    : item)),
});
