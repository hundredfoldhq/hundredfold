import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";

/** The config file of a calendar, relative to the instance home (contracts/config-file.md). */
export function configPathOf(owner: string): string {
  return `calendar/${owner === OPERATOR_ASSIGNEE ? "operator" : owner.replace(":", "-")}.md`;
}
