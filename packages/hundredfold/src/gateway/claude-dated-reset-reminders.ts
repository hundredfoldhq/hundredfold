import { KIND_LABELS, limitReminder, timeReminder, useByText, type Reminder } from "../shared/claude-dated-reset-rules.js";
import { changeDatedResets, readDatedResets, type DatedReset } from "../shared/claude-dated-reset-store.js";
import { readClaudeUsageHistory, usageHistoryPath, type UsageSample } from "../shared/claude-usage-history.js";
import { weeklyResetAccounts, type ResetAccount } from "../shared/claude-weekly-reset-accounts.js";
import type { HundredfoldConfig } from "../shared/types.js";

/**
 * Telling the operator that a held one-off reset is about to expire, or that a limit it gives back has been reached.
 * A reminder is marked as sent only once it was delivered. It runs after the limits refresh; it has no timer.
 */

export const CLAUDE_USAGE_SETTINGS_URL = "https://claude.ai/settings/usage";

/** A reading older than this says nothing of the limit now. */
const SAMPLE_AGE_MS = 60 * 60_000;

export function latestSample(account: string, now: number): UsageSample | undefined {
  return readClaudeUsageHistory(now - SAMPLE_AGE_MS, usageHistoryPath(account)).at(-1);
}

export interface ReminderDeps {
  now: () => number;
  notify: (message: string, onResult: (sent: boolean) => void) => void;
  sample: (account: string, now: number) => UsageSample | undefined;
}

const named = (reset: DatedReset, account: ResetAccount): string => `The ${KIND_LABELS[reset.kind]} limit reset on the Claude account "${account.label}"`;

const expiring = (reset: DatedReset, account: ResetAccount): string =>
  `${named(reset, account)} must be used by ${useByText(Date.parse(reset.useBy))}. Use it at ${CLAUDE_USAGE_SETTINGS_URL}.`;

const reached = (reset: DatedReset, account: ResetAccount): string =>
  `The Claude account "${account.label}" has reached a limit that its ${KIND_LABELS[reset.kind]} reset gives back. The reset is held until ${useByText(Date.parse(reset.useBy))}. Use it at ${CLAUDE_USAGE_SETTINGS_URL}.`;

export class DatedResetReminders {
  /** Sent and not yet answered, so a second look does not send it again. */
  private readonly sending = new Set<string>();

  constructor(private readonly deps: ReminderDeps) {}

  send(config: HundredfoldConfig): void {
    const record = readDatedResets();
    if (!record) return;
    const now = this.deps.now();
    for (const account of weeklyResetAccounts(config)) {
      const held = record.resets.filter((reset) => reset.account === account.key && (reset.state === "held" || reset.state === "needs-person"));
      if (held.length === 0) continue;
      const sample = this.deps.sample(account.key, now);
      for (const reset of held) {
        this.deliver(reset, timeReminder(reset, now), expiring(reset, account));
        this.deliver(reset, limitReminder(reset, sample, now), reached(reset, account));
      }
    }
  }

  private deliver(reset: DatedReset, reminder: Reminder | undefined, message: string): void {
    if (!reminder) return;
    const flight = `${reset.id}:${reminder.keys.at(-1)}`;
    if (this.sending.has(flight)) return;
    this.sending.add(flight);
    this.deps.notify(message, (sent) => {
      this.sending.delete(flight);
      if (!sent) return;
      changeDatedResets((record) => {
        const kept = record.resets.find((each) => each.id === reset.id);
        if (!kept) return false;
        kept.reminded = [...new Set([...kept.reminded, ...reminder.keys])];
      });
    });
  }
}
