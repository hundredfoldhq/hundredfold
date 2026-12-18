import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { modelText } from "@/components/people/own-employees"
import { useOrg } from "@/hooks/use-employees"
import { accountsApi } from "@/lib/accounts-api"
import { makePlanner, type PlannerAnswer, type PlannerWire } from "@/lib/calendar-api"
import { slugTitle } from "@/lib/department-name"
import { engineDisplayName } from "@/lib/engine-names"
import { CALENDAR_KEY } from "@/routes/calendar/use-calendar"
import { FieldBlock } from "../../shared"

/* The planner (spec 013, personal-department.md section 4; call C86): the scheduler as an employee of the person's own, so that
 * they can ask it why a block moved. A calendar that was on before has none, and the app offers it with one button. */

const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-secondary)]"

/** Why none may be made now, in words. */
const UNAVAILABLE: Record<NonNullable<PlannerWire["unavailable"]>, string> = {
  operator_account_unset: "Employees of your own wait until it is settled which owner account is the operator. Choose it above.",
  board_member: "Your scheduler plans your calendar without an employee of its own. Your own employees take the Todos you give them, and chat.",
}

/** What each refusal says, and what to do about it. */
const REFUSED: Record<string, string> = {
  operator_account_unset: UNAVAILABLE.operator_account_unset,
  planner_not_for_members: UNAVAILABLE.board_member,
  planner_not_needed: "The config file already names the employee that runs the scheduler. Change it in the file.",
  calendar_config_uneditable: "The config file has problems, or can't be changed without touching the rest of it. Put them right, or name an employee in the file yourself, and ask again.",
  planner_no_engine: "No engine that scheduler runs can be held to is allowed, so a planner could never run. Allow one under calendar.runs.allowed.engines in config.yaml.",
  planner_would_hold_runs: "A planner would hold this calendar's runs back, so none was made.",
  planner_failed: "The planner could not be made, and nothing of it was kept. Try again.",
  calendar_off: "Turn the calendar on first.",
}

export const refusalText = (answer: Extract<PlannerAnswer, { made: false }>): string => REFUSED[answer.code] ?? answer.error

/** The planner's name, and what it runs on. The model is the one its file names; with none it follows the default, never an alias. */
function Present({ name }: { name: string }) {
  const org = useOrg()
  // Only the person's own employees are listed here; one the file names that is not theirs has no model line.
  const own = useQuery({ queryKey: ["own-employees"], queryFn: accountsApi.listOwnEmployees, retry: false })
  const found = own.data?.find((employee) => employee.name === name)
  const displayName = org.data?.employees.find((employee) => employee.name === name)?.displayName ?? found?.displayName ?? slugTitle(name)
  return (
    <FieldBlock>
      <div className="flex flex-wrap items-center gap-[var(--space-3)]" data-testid="planner">
        <EmployeeAvatar name={name} size={28} />
        <div className="min-w-32 flex-1">
          <div className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{displayName}</div>
          <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
            {found ? `${engineDisplayName(found.engine)} · ${modelText(found)}` : "Runs your scheduler"}
          </div>
        </div>
        <Button asChild variant="secondary" className="max-md:min-h-11">
          <Link to={`/?employee=${encodeURIComponent(name)}`} aria-label={`Chat with ${displayName}`}>Chat with it</Link>
        </Button>
      </div>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Ask it why a block moved. It answers from the run's record.</p>
    </FieldBlock>
  )
}

function Offer({ owner }: { owner?: string }) {
  const queryClient = useQueryClient()
  const [refused, setRefused] = useState<Extract<PlannerAnswer, { made: false }> | null>(null)
  const make = useMutation({
    mutationFn: () => makePlanner(owner),
    onSuccess: async (answer) => {
      setRefused(answer.made ? null : answer)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...CALENDAR_KEY, owner ?? null, "settings"] }),
        queryClient.invalidateQueries({ queryKey: ["own-employees"] }),
      ])
    },
  })
  return (
    <FieldBlock>
      <p className={NOTE}>Your scheduler can be an employee of your own, so that you can ask it why a block moved.</p>
      <div>
        <Button disabled={make.isPending} onClick={() => { setRefused(null); make.mutate() }}>Add the planner</Button>
      </div>
      {refused && (
        <div role="alert" className="flex flex-col gap-1 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]" data-testid="planner-refused">
          <p>{refusalText(refused)}</p>
          {refused.problems.length > 0 && <ul className="list-disc pl-5">{refused.problems.map((problem) => <li key={problem} className="break-words">{problem}</li>)}</ul>}
        </div>
      )}
      {make.isError && <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">{make.error.message}</p>}
    </FieldBlock>
  )
}

/** The planner, where the calendar has one; the button, where it may have one; and why not, where it may not. Nothing where the calendar is off. */
export function PlannerRow({ planner, owner }: { planner: PlannerWire | undefined; owner?: string }) {
  if (!planner) return null
  if (planner.employee) return <Present name={planner.employee} />
  if (planner.offer) return <Offer owner={owner} />
  if (planner.unavailable) {
    return (
      <FieldBlock>
        <p className={NOTE} data-testid="planner-unavailable">
          {UNAVAILABLE[planner.unavailable]}
          {planner.unavailable === "board_member" && <>{" "}<Link to="/employees" className="text-[var(--accent)] underline underline-offset-2">Your employees</Link>.</>}
        </p>
      </FieldBlock>
    )
  }
  return null
}
