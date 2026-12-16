import { useEffect, useId, useMemo, useState } from "react"
import { api } from "@/lib/api"
import type { Employee, EmployeeUpdate } from "@/lib/api"
import { EmployeeFallbackRow, employeeChainOf, refreshFallbackChains, sameChain } from "./employee-fallback-field"
import { isConfined, type DepartmentScopeWire } from "@/lib/department-api"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { DIALOG_ACTION_CLASS, DIALOG_CANCEL_CLASS } from "@/components/ui/dialog-actions"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ModelSelectorRow, type SelectorValue } from "@/components/chat/model-selector-row"

const RANKS = ["executive", "manager", "senior", "employee"] as const
const NONE = "__none__"

/* The API edits an employee's `department:` field, not where its file sits, and a
 * scoped or dedicated department's members are the files under org/<slug>. A move
 * into or out of one is refused, so the editor does not offer it. */
function fileMoveHint(slug: string): string {
  return `Scope follows the file location under org/${slug}; move the YAML by hand.`
}

function firstReportsTo(rt: Employee["reportsTo"]): string {
  if (!rt) return ""
  return Array.isArray(rt) ? (rt[0] ?? "") : rt
}

interface FieldProps {
  label: string
  children: React.ReactNode
  hint?: string
  /** The id of the text control the label names. A select names itself (its trigger's aria-label). */
  htmlFor?: string
}
function Field({ label, children, hint, htmlFor }: FieldProps) {
  return (
    <div className="flex flex-col gap-[var(--space-1)]">
      <label htmlFor={htmlFor} className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">
        {label}
      </label>
      {children}
      {hint && <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{hint}</span>}
    </div>
  )
}

function ReadonlyValue({ children, testId, tall }: {
  children: React.ReactNode
  testId?: string
  tall?: boolean
}) {
  return (
    <div
      data-testid={testId}
      aria-readonly="true"
      className={`w-full rounded-[var(--radius-md)] bg-surface-secondary px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-subheadline)] text-[var(--text-secondary)] ${
        tall ? "max-h-60 min-h-40 overflow-y-auto whitespace-pre-wrap leading-relaxed" : "min-h-9"
      }`}
    >
      {children}
    </div>
  )
}

export function EmployeeEditor({
  employee,
  showFallback = false,
  onCancel,
  onSaved,
}: {
  employee: Employee
  /** Open at the fallback chain rather than the top. */
  showFallback?: boolean
  onCancel: () => void
  onSaved: (emp: Employee) => void
}) {
  const [displayName, setDisplayName] = useState(employee.displayName || employee.name)
  const [department, setDepartment] = useState(employee.department || "")
  const [rank, setRank] = useState<Employee["rank"]>(employee.rank)
  const [reportsTo, setReportsTo] = useState(firstReportsTo(employee.reportsTo))
  const [persona, setPersona] = useState(employee.persona || "")
  const [alwaysNotify, setAlwaysNotify] = useState(employee.alwaysNotify ?? true)
  const [cliFlags, setCliFlags] = useState((employee.cliFlags ?? []).join(" "))
  const [selector, setSelector] = useState<SelectorValue>({
    engine: employee.engine,
    model: employee.model,
    effortLevel: employee.effortLevel,
  })
  const [fallback, setFallback] = useState(() => employeeChainOf(employee))
  const [fallbackBlocked, setFallbackBlocked] = useState(false)
  const isSystem = employee.system === true
  const ids = useId()

  // Department + reportsTo option lists come from the live org.
  const [departments, setDepartments] = useState<string[]>([])
  // Null until the org loads: the control stays read-only until it is known which moves the API allows.
  const [scopes, setScopes] = useState<Record<string, DepartmentScopeWire> | null>(null)
  const confined = (slug: string) => isConfined(scopes?.[slug])
  const inConfined = !!employee.department && confined(employee.department)
  const offersConfined = departments.some(confined)
  const [employeeNames, setEmployeeNames] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Open while a changed fallback waits for "just this one" or "this one and its reports".
  const [askScope, setAskScope] = useState(false)
  const reports = employee.fallbackReports ?? []

  useEffect(() => {
    api.getOrg().then((o) => {
      setDepartments(o.departments)
      setScopes(o.departmentScopes ?? {})
      setEmployeeNames(o.employees.map((e) => e.name).filter((n) => n !== employee.name))
    }).catch(() => {})
  }, [employee.name])

  const personaInvalid = persona.trim().length === 0
  const displayNameInvalid = displayName.trim().length === 0
  const canSave = !saving && !personaInvalid && !displayNameInvalid && !fallbackBlocked

  // Build a patch of only the changed fields.
  const patch = useMemo<EmployeeUpdate>(() => {
    const p: EmployeeUpdate = {}
    if (displayName !== (employee.displayName || employee.name)) p.displayName = displayName.trim()
    if (department !== (employee.department || "")) p.department = department
    if (rank !== employee.rank) p.rank = rank
    const origReports = firstReportsTo(employee.reportsTo)
    if (reportsTo !== origReports) p.reportsTo = reportsTo || undefined
    if (persona !== employee.persona) p.persona = persona
    if (alwaysNotify !== (employee.alwaysNotify ?? true)) p.alwaysNotify = alwaysNotify
    const flags = cliFlags.split(/\s+/).filter(Boolean)
    if (flags.join(" ") !== (employee.cliFlags ?? []).join(" ")) p.cliFlags = flags
    if (selector.engine !== employee.engine) p.engine = selector.engine
    if (selector.model !== employee.model) p.model = selector.model
    if (selector.effortLevel !== employee.effortLevel) p.effortLevel = selector.effortLevel
    if (!sameChain(fallback, employeeChainOf(employee))) p.fallback = fallback
    return p
  }, [displayName, department, rank, reportsTo, persona, alwaysNotify, cliFlags, selector, fallback, employee])

  const dirty = Object.keys(patch).length > 0

  // A changed fallback on an employee with reports asks first; anything else saves as it always did.
  function requestSave() {
    if (!canSave) return
    if (patch.fallback !== undefined && reports.length > 0) setAskScope(true)
    else void save()
  }

  async function save(applyToReports = false) {
    if (!canSave) return
    setAskScope(false)
    setSaving(true)
    setError(null)
    try {
      const res = await api.updateEmployee(employee.name, applyToReports ? { ...patch, applyToReports: true } : patch)
      refreshFallbackChains()
      const failed = res.cascade?.failed ?? []
      if (failed.length > 0) {
        // The employee is written; name the reports that are not rather than closing over it.
        setError(`Saved ${employee.name}, but not ${failed.map((f) => `${f.name} (${f.error})`).join(", ")}. Save again to retry.`)
        setSaving(false)
        return
      }
      if (res.employee) onSaved(res.employee)
      else onSaved({ ...employee, ...patch } as Employee)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save")
      setSaving(false)
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      requestSave()
    }
  }

  return (
    <div
      className="flex flex-col gap-[var(--space-4)]"
      onKeyDown={onKeyDown}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="m-0 text-[length:var(--text-title3)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
            Edit employee
          </h2>
          {isSystem && (
            <span className="rounded-full bg-default px-2 text-[length:var(--text-caption2)] leading-5 font-[var(--weight-semibold)] text-default-foreground">
              System
            </span>
          )}
        </div>
        <span className="text-[length:var(--text-caption2)] font-[family-name:var(--font-mono)] text-[var(--text-tertiary)]">
          {employee.name}
        </span>
      </div>

      <Field label="Display name" htmlFor={isSystem ? undefined : `${ids}-name`}>
        {isSystem ? (
          <ReadonlyValue>{displayName}</ReadonlyValue>
        ) : (
          <Input
            id={`${ids}-name`}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            aria-invalid={displayNameInvalid}
          />
        )}
        {displayNameInvalid && (
          <span className="text-[length:var(--text-caption1)] text-[var(--system-red)]">Required.</span>
        )}
      </Field>

      <div className="grid grid-cols-2 gap-[var(--space-3)]">
        <Field label="Rank">
          {isSystem ? (
            <ReadonlyValue testId="system-readonly-rank">{rank.charAt(0).toUpperCase() + rank.slice(1)}</ReadonlyValue>
          ) : <Select value={rank} onValueChange={(v) => setRank(v as Employee["rank"])}>
            <SelectTrigger aria-label="Rank">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RANKS.map((r) => (
                <SelectItem key={r} value={r}>
                  {r.charAt(0).toUpperCase() + r.slice(1)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>}
        </Field>

        <Field label="Department">
          {isSystem ? (
            <ReadonlyValue testId="system-readonly-department">{department || "None"}</ReadonlyValue>
          ) : !scopes ? (
            <ReadonlyValue testId="pending-readonly-department">{department || "None"}</ReadonlyValue>
          ) : inConfined ? (
            <ReadonlyValue testId="confined-readonly-department">{department}</ReadonlyValue>
          ) : <Select value={department || NONE} onValueChange={(v) => setDepartment(v === NONE ? "" : v)}>
            <SelectTrigger aria-label="Department">
              <SelectValue placeholder="None" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>None</SelectItem>
              {departments.map((d) => confined(d) ? (
                <SelectItem key={d} value={d} disabled>
                  {d}{" "}
                  <span className="text-[var(--text-tertiary)]">· {scopes[d]}</span>
                </SelectItem>
              ) : (
                <SelectItem key={d} value={d}>{d}</SelectItem>
              ))}
              {department && !departments.includes(department) && (
                <SelectItem value={department}>{department}</SelectItem>
              )}
            </SelectContent>
          </Select>}
        </Field>

        {!isSystem && (inConfined || offersConfined) && (
          <span
            data-testid="department-file-move-hint"
            className="col-span-2 -mt-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]"
          >
            {fileMoveHint(inConfined ? employee.department! : "<slug>")}
          </span>
        )}
      </div>

      <Field label="Reports to" hint="Changing this re-parents the node on the map.">
        {isSystem ? (
          <ReadonlyValue>{reportsTo || "None (top level)"}</ReadonlyValue>
        ) : <Select value={reportsTo || NONE} onValueChange={(v) => setReportsTo(v === NONE ? "" : v)}>
          <SelectTrigger aria-label="Reports to">
            <SelectValue placeholder="None" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>None (top level)</SelectItem>
            {employeeNames.map((n) => (
              <SelectItem key={n} value={n}>{n}</SelectItem>
            ))}
          </SelectContent>
        </Select>}
      </Field>

      <Field label="Engine · Model · Effort" hint="Applies to new sessions for this employee.">
        <div className="rounded-[var(--radius-md)] bg-surface-secondary px-[var(--space-3)] py-[var(--space-2)]">
          <ModelSelectorRow mode="new" value={selector} onChange={setSelector} />
        </div>
      </Field>

      <EmployeeFallbackRow employee={employee} engine={selector.engine ?? employee.engine} model={selector.model ?? employee.model} value={fallback} onChange={setFallback} onBlockedChange={setFallbackBlocked} locked={isSystem} reveal={showFallback} />

      <Field label="Persona / instructions" htmlFor={isSystem ? undefined : `${ids}-persona`}>
        {isSystem ? (
          <ReadonlyValue testId="system-readonly-persona" tall>{persona}</ReadonlyValue>
        ) : (
          <>
            <Textarea
              id={`${ids}-persona`}
              rows={10}
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              aria-invalid={personaInvalid}
            />
            <div className="flex justify-between">
              {personaInvalid ? (
                <span className="text-[length:var(--text-caption1)] text-[var(--system-red)]">Persona cannot be empty.</span>
              ) : <span />}
              <span className="text-[length:var(--text-caption1)] tabular-nums text-[var(--text-tertiary)]">{persona.length} chars</span>
            </div>
          </>
        )}
      </Field>

      <Field label="CLI flags" hint="Space-separated, e.g. --chrome" htmlFor={isSystem ? undefined : `${ids}-flags`}>
        {isSystem ? (
          <ReadonlyValue>{cliFlags || "None"}</ReadonlyValue>
        ) : (
          <Input id={`${ids}-flags`} value={cliFlags} onChange={(e) => setCliFlags(e.target.value)} />
        )}
      </Field>

      <div className="flex items-center justify-between">
        <label htmlFor={`${ids}-notify`} className="text-[length:var(--text-subheadline)] text-[var(--text-primary)]">Always notify</label>
        <Switch id={`${ids}-notify`} checked={alwaysNotify} onCheckedChange={setAlwaysNotify} />
      </div>

      {error && (
        <div
          className="rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-caption1)] text-danger-soft-foreground"
        >
          {error}
        </div>
      )}

      <div className="sticky bottom-[calc(49px+var(--safe-bottom))] flex items-center justify-end gap-[var(--space-2)] bg-overlay py-[var(--space-2)] lg:bottom-0">
        <Button variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
        <Button onClick={requestSave} disabled={!canSave || !dirty}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>

      {askScope && (
        <Dialog open onOpenChange={(open) => { if (!open) setAskScope(false) }}>
          <DialogContent className="max-w-[420px] border-0" overlayClassName="bg-[var(--scrim)]" showCloseButton={false} role="alertdialog">
            <DialogTitle>Apply the fallback to children?</DialogTitle>
            <DialogDescription data-testid="fallback-scope-question">
              Apply to just this employee, or to all {reports.length} {reports.length === 1 ? "child" : "children"} as well?
            </DialogDescription>
            <ul className="m-0 max-h-40 list-none overflow-y-auto p-0 text-[length:var(--text-caption1)] font-[family-name:var(--font-mono)] text-[var(--text-tertiary)]" aria-label="Children">
              {reports.map((name) => <li key={name}>{name}</li>)}
            </ul>
            <div className="mt-1 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setAskScope(false)} className={DIALOG_CANCEL_CLASS}>Cancel</button>
              <button type="button" onClick={() => void save(false)} className={DIALOG_CANCEL_CLASS + " border border-[var(--separator)]"}>Just this one</button>
              <button type="button" onClick={() => void save(true)} className={DIALOG_ACTION_CLASS}>{reports.length === 1 ? "This one and its child" : `This one and all ${reports.length}`}</button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
