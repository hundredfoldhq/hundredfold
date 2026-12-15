import { useMemo } from "react"
import { USAGE_NONE, type UsageAccount, type UsageFilter, type UsageSource } from "@hundredfold/usage-analytics-wire"
import { useDepartmentName } from "@/hooks/use-department-name"
import { useOrg } from "@/hooks/use-employees"
import { useModelRegistry } from "@/hooks/use-model-registry"
import { engineDisplayName } from "@/lib/engine-names"

const SOURCE_NAMES: Record<UsageSource, string> = {
  cron: "Cron and automations",
  connector: "Connector",
  todo: "Todo",
  agent: "Agent",
  web: "Web",
}

export const ACCOUNT_NOT_RECORDED = "Login not recorded"
export const OWN_LOGIN = "Gateway's own login"
const REMOTE_LOGIN = "Login on"

/** What a login is called: the name config gives it, followed by the machine it is on when that is another one. A login
 *  with no name is the gateway's own, or, on another machine, "Login on" that machine's ssh destination (`ann@box`, or
 *  just `box`): the user is what tells two logins on one machine apart. `__none__` is the logins history from before the
 *  gateway kept them cannot name. */
export function accountName(account: Pick<UsageAccount, "name" | "host"> | undefined, key: string): { name: string; host: string | null } {
  if (key === USAGE_NONE) return { name: ACCOUNT_NOT_RECORDED, host: null }
  if (!account) return { name: key, host: null }
  const name = account.name?.trim()
  const host = account.host?.trim() || null
  if (name) return { name, host }
  return host ? { name: `${REMOTE_LOGIN} ${host}`, host: null } : { name: OWN_LOGIN, host: null }
}

/** One string for a login, for a table cell or an accessible name: "Work", "CI runner on build-host", "Login on ann@box". */
export function accountLabel(account: Pick<UsageAccount, "name" | "host"> | undefined, key: string): string {
  const { name, host } = accountName(account, key)
  return host ? `${name} on ${host}` : name
}

/** A login with its engine, where the engine is not already said by what is around it: "Claude: Work". */
export function accountWithEngine(account: UsageAccount | undefined, key: string, engine: string): string {
  return `${engineDisplayName(engine)}: ${accountLabel(account, key)}`
}

/** The answer's accounts by key. A key says its engine, so no two engines share one (`__none__` is not in the list). */
export function accountIndex(accounts: readonly UsageAccount[] | undefined): Map<string, UsageAccount> {
  return new Map((accounts ?? []).map((account) => [account.key, account]))
}

interface Sources {
  models: Map<string, string>
  employees: Map<string, string>
  department: (slug: string) => string
}

const NAMERS: Record<UsageFilter, (value: string, from: Sources) => string> = {
  engine: (value) => engineDisplayName(value),
  // The answer names a login (`accountNames`); this is what one is called before it has, or when it is gone from the answer.
  account: (value) => (value === USAGE_NONE ? ACCOUNT_NOT_RECORDED : value),
  model: (value, from) => (value === USAGE_NONE ? "Model not named" : (from.models.get(value) ?? value)),
  employee: (value, from) => (value === USAGE_NONE ? "No employee" : from.employees.get(value) || value),
  department: (value, from) => (value === USAGE_NONE ? "No department" : from.department(value)),
  source: (value) => SOURCE_NAMES[value as UsageSource] ?? value,
}

/** What a filter value or a ranked row is called: the employee's, department's and model's display names, the engine's
 *  and the source's own, and the sentinel `__none__` in words. A value nothing names stays as it came. */
export function useUsageNames(): (kind: UsageFilter, value: string) => string {
  const org = useOrg().data
  const registry = useModelRegistry().data
  const department = useDepartmentName()
  const employees = useMemo(() => new Map((org?.employees ?? []).map((employee) => [employee.name, employee.displayName])), [org])
  const models = useMemo(() => {
    const names = new Map<string, string>()
    for (const entry of Object.values(registry?.engines ?? {})) for (const model of entry.models) if (!names.has(model.id)) names.set(model.id, model.label)
    return names
  }, [registry])
  return useMemo(() => (kind, value) => NAMERS[kind](value, { models, employees, department }), [models, employees, department])
}
