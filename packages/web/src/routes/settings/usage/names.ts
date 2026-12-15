import { useMemo } from "react"
import { USAGE_NONE, type UsageFilter, type UsageSource } from "@hundredfold/usage-analytics-wire"
import { useDepartmentName } from "@/hooks/use-department-name"
import { useOrg } from "@/hooks/use-employees"
import { useModelRegistry } from "@/hooks/use-model-registry"
import { engineDisplayName } from "@/lib/engine-names"

const SOURCE_NAMES: Record<UsageSource, string> = {
  cron: "Cron",
  connector: "Connector",
  todo: "Todo",
  agent: "Agent",
  web: "Web",
}

type Kind = UsageFilter | "groupModel"
interface Sources {
  models: Map<string, string>
  employees: Map<string, string>
  department: (slug: string) => string
}

const NAMERS: Record<Kind, (value: string, from: Sources) => string> = {
  engine: (value) => engineDisplayName(value),
  model: (value, from) => from.models.get(value) ?? value,
  groupModel: (value, from) => (value === USAGE_NONE ? "Model not named" : (from.models.get(value) ?? value)),
  employee: (value, from) => (value === USAGE_NONE ? "No employee" : from.employees.get(value) || value),
  department: (value, from) => (value === USAGE_NONE ? "No department" : from.department(value)),
  source: (value) => SOURCE_NAMES[value as UsageSource] ?? value,
}

/** What a filter value or a ranked row is called: the employee's, department's and model's display names, the engine's
 *  and the source's own, and the sentinel `__none__` in words. A value nothing names stays as it came. */
export function useUsageNames(): (kind: Kind, value: string) => string {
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
