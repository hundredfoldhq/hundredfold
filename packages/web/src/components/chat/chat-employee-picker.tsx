import { EmployeePicker } from '@/components/employees/employee-picker'
import type { Employee } from '@/lib/api'
import { PortalMark } from "@/components/brand-mark"

type PickerEmployee = Pick<Employee, 'name' | 'displayName' | 'department' | 'rank'>

interface ChatEmployeePickerProps {
  employees: PickerEmployee[]
  selectedEmployee: string | null
  onSelect: (employeeName: string | null) => void
  portalName: string
}

export function ChatEmployeePicker({
  employees,
  selectedEmployee,
  onSelect,
  portalName,
}: ChatEmployeePickerProps) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 w-full max-w-md mx-auto">
      <p className="text-subheadline text-[var(--text-secondary)]">
        Who do you want to talk to?
      </p>
      <EmployeePicker
        employees={employees}
        selected={selectedEmployee}
        onSelect={onSelect}
        label="Employees"
        lead={{
          label: portalName,
          content: (
            <>
              <span className="flex size-6 shrink-0 items-center justify-center text-title3">
                <PortalMark size={24} />
              </span>
              <div className="flex-1 min-w-0">
                <span className="text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
                  {portalName}
                </span>
              </div>
              <span className="text-[length:var(--text-caption2)] text-[var(--accent-soft-foreground)] bg-[var(--accent-fill)] rounded px-1.5 py-0.5 font-[var(--weight-medium)] shrink-0">
                COO
              </span>
            </>
          ),
        }}
      />
    </div>
  )
}
