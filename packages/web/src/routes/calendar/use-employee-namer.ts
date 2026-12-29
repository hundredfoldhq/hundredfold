import { useCallback } from "react"
import { useOrg } from "@/hooks/use-employees"
import { slugTitle } from "@/lib/department-name"

/** An employee's name as the app knows it, for what a start says of whom it starts; its slug made readable until the org is read. */
export function useEmployeeNamer(): (employee: string) => string {
  const employees = useOrg().data?.employees
  return useCallback((employee) => employees?.find((one) => one.name === employee)?.displayName ?? slugTitle(employee), [employees])
}
