import { del, patch, post, put } from "./api"
import type { DatedResetKind, DatedResetsView } from "./api-engine-limits"

/** One-off limit resets with a use-by date, per local Claude account. Every write is operator only. */

const BASE = "/api/engine-limits/dated-resets"

export interface DatedResetsAnswer {
  account: string
  datedResets: DatedResetsView
}

export const addDatedReset = (account: string, kind: DatedResetKind, useBy: string) =>
  post<DatedResetsAnswer>(BASE, { account, kind, useBy })

export const setDatedResetState = (id: string, state: "used" | "held") =>
  patch<DatedResetsAnswer>(`${BASE}/${encodeURIComponent(id)}`, { state })

export const deleteDatedReset = (id: string) => del<DatedResetsAnswer>(`${BASE}/${encodeURIComponent(id)}`)

export const setDatedResetAutoUse = (account: string, enabled: boolean) =>
  put<DatedResetsAnswer>(`${BASE}/auto-use`, { account, enabled })
