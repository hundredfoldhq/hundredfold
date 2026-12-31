import { Handle, Position, type NodeProps } from "@xyflow/react"
import type { Employee } from "@/lib/api"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { NO_DEPARTMENT } from "@/components/org/layout/constants"
import { deptHue } from "@/components/org/layout/dept-color"
import { ClaudeProfileBadge } from "@/components/org/claude-profile"
import { DepartmentScopeBadge } from "@/components/department-scope-badge"
import { engineDisplayName } from "@/lib/engine-names"
import type { DepartmentScopeWire } from "@/lib/department-api"
import { rankLabel } from "@/lib/rank-label"

type EmployeeNodeData = Employee & Record<string, unknown>

function roleLabel(emp: EmployeeNodeData): string {
  if (emp.rank === "executive") return "COO"
  return rankLabel(emp.rank)
}

export function EmployeeNode({ data, selected }: NodeProps) {
  const employee = data as EmployeeNodeData
  const isExec = employee.rank === "executive"
  const label = employee.displayName || employee.name

  // A raised panel on its department's well (Hero's org node). The selection is a 2px accent ring;
  // the COO, the top of the tree, keeps a quiet accent edge all round.
  return (
    <div
      className="group hover-lift relative w-[220px] h-[88px] flex items-center gap-[var(--space-2)] px-[var(--space-3)] rounded-[var(--radius-md)] bg-surface cursor-pointer overflow-hidden"
      style={{
        boxShadow: selected
          ? "0 0 0 2px var(--accent), var(--surface-shadow)"
          : isExec
            ? "0 0 0 1px color-mix(in oklab, var(--accent) 45%, var(--separator)), var(--surface-shadow)"
            : "var(--surface-shadow)",
      }}
    >
      <EmployeeAvatar name={employee.name} size={isExec ? 28 : 22} />

      {/* The name gets the whole row (wrapping to a second line) so cards stay tellable apart at any
          zoom; the role and the badges share the line below it instead of competing with the name. */}
      <div className="flex-1 min-w-0 flex flex-col gap-[var(--space-1)]">
        <div
          data-testid="employee-node-name"
          title={label}
          className={`${isExec ? "text-[length:var(--text-body)] font-[var(--weight-bold)] tracking-[var(--tracking-tight)]" : "text-[length:var(--text-subheadline)] font-[var(--weight-semibold)]"} text-[var(--text-primary)] line-clamp-2 break-words leading-[var(--leading-tight)]`}
        >
          {label}
        </div>
        <div className="flex items-center gap-[var(--space-1)] min-w-0">
          <span className="shrink-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)] whitespace-nowrap">
            {roleLabel(employee)}
          </span>
          {/* Engine always; the model joins below on hover or selection to keep nodes quiet */}
          <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--accent-fill)] px-[var(--space-2)] text-[length:var(--text-caption2)] leading-4 font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)]">
            {engineDisplayName(employee.engine)}
          </span>
        </div>
        {/* The profile badge and the revealed model share this line, each able to shrink to ellipsis
            but neither fighting the name or the engine badge. With no profile the line only exists
            while the model is shown, so a quiet card keeps no empty row. */}
        {(employee.claudeProfile || employee.model) && (
          <div
            className={`${employee.claudeProfile || selected ? "flex" : "hidden group-hover:flex"} items-center gap-[var(--space-1)] min-w-0`}
          >
            <ClaudeProfileBadge profile={employee.claudeProfile} />
            {employee.model && (
              <span
                data-testid="employee-node-model"
                title={employee.model}
                className={`min-w-0 truncate rounded-full bg-[var(--fill-tertiary)] px-[var(--space-2)] text-[length:var(--text-caption2)] leading-4 text-[var(--text-tertiary)] ${selected ? "inline-block" : "hidden group-hover:inline-block"}`}
              >
                {employee.model}
              </span>
            )}
          </div>
        )}
      </div>

      <Handle type="target" position={Position.Top} style={{ opacity: 0 }} />
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0 }} />
    </div>
  )
}

export function DepartmentGroupNode({ data }: NodeProps) {
  const { label, scope } = data as { label: string; scope?: DepartmentScopeWire } & Record<string, unknown>
  const hue = deptHue(label)
  return (
    <div
      className={`w-full h-full relative rounded-[var(--radius-xl)] bg-surface-secondary overflow-hidden ${label === NO_DEPARTMENT ? "" : "cursor-pointer"}`}
      data-testid={`department-group-${label}`}
      style={{ ["--dept-h" as string]: String(hue) }}
    >
      {/* The department's hue is a leading dot beside its name, never a stripe: the name says which it is. */}
      <div className="absolute top-[var(--space-2)] left-0 right-0 flex items-center justify-center gap-[var(--space-2)] select-none pointer-events-none">
        <span aria-hidden className="org-dept-accent size-2 shrink-0 rounded-full" />
        <span className="text-[length:var(--text-subheadline)] leading-5 font-[var(--weight-semibold)] capitalize text-[var(--text-primary)]">
          {label}
        </span>
        <DepartmentScopeBadge scope={scope} />
      </div>
    </div>
  )
}

export const nodeTypes = {
  employeeNode: EmployeeNode,
  departmentGroup: DepartmentGroupNode,
}
