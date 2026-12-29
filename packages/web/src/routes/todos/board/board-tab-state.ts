import { createTabRecords } from "./tab-records"

/* The filters a `board:` tab keeps beside its id (board-tab-key.ts), one record per tab id
 * (`hundredfold-board-tab:<tabId>`, tab-records.ts). The record goes when the tab closes. */

const records = createTabRecords<{ search: string }>(
  "hundredfold-board-tab:",
  (stored) => ({ search: typeof stored.search === "string" ? stored.search : "" }),
  { search: "" },
)

export const readBoardTabSearch = (tabId: string): string => records.read(tabId).search
export const writeBoardTabSearch = (tabId: string, search: string): void => records.write(tabId, { search })
export const clearBoardTabState = records.clear
export const useBoardTabSearch = (tabId: string): string => records.useRecord(tabId).search
