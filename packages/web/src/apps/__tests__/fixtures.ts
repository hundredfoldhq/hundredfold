import type { AppRow } from '../types'

/** An app row as the gateway lists it, with only what a test names changed. */
export function appRow(id: string, over: Partial<AppRow> = {}): AppRow {
  return {
    id,
    name: id,
    enabled: true,
    status: 'ok',
    warnings: [],
    build: `${id}-build-1`,
    icon: { svg: false },
    hasPage: true,
    hasPanel: false,
    commands: [],
    functions: [],
    webhooks: [],
    background: null,
    hasSettings: false,
    ...over,
  }
}
