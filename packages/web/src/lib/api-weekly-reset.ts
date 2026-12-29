import { put } from "./api"
import type { WeeklyResetView } from "./api-engine-limits"

/** Switches Claude Code's weekly 5-hour limit reset on or off for a local Claude account. Operator only. */
export const setWeeklyReset = (account: string, enabled: boolean) =>
  put<{ account: string; weeklyReset: WeeklyResetView }>("/api/engine-limits/weekly-reset", { account, enabled })
