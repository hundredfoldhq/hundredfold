import { previewKey } from "../series-preview.js";
import type { ComingDay } from "./resolve.js";

/**
 * A repeat's days to come, which have no Todo yet, as the placer and the orders name them. The id says the repeat and the day,
 * so whoever tells an order whose end is one can name the repeat instead.
 */

const PREFIX = "preview:";

export const previewId = (seriesId: string, date: string): string => `${PREFIX}${previewKey(seriesId, date)}`;

export const isPreviewId = (id: string): boolean => id.startsWith(PREFIX);

/** The repeat of a coming day's id, or the id itself for a Todo or a repeat. */
export const endOfPreview = (id: string): string => (isPreviewId(id) ? id.slice(PREFIX.length, id.lastIndexOf(":")) : id);

export interface Occurring {
  seriesId: string;
  date: string;
  start?: string | null;
  end?: string | null;
  /** Set when the placer chose the time, which is then no fixed time. */
  planned?: true;
}

/** One entry for each day, with the time of a day at a fixed time, which is where it stays. */
export function comingDays(days: readonly Occurring[]): ComingDay[] {
  const found = new Map<string, ComingDay>();
  for (const { seriesId, date, start, end, planned } of days) {
    const id = previewId(seriesId, date);
    found.set(id, { id, seriesId, date, ...(start && end && !planned ? { start, end } : {}) });
  }
  return [...found.values()];
}
