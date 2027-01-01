import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api } from "@/lib/api"
import type { CronJobWire } from "./shared"

/** Saves one yes-or-no field of a job, showing it at once and putting it back if the gateway refuses. */
export function useJobSwitch(id: string, field: "enabled" | "todo" | "runIfMissed") {
  const qc = useQueryClient()
  // A `problem` about the field being saved is answered by the save; one about another field still stands.
  const saved = (job: CronJobWire, value: boolean): CronJobWire => ({
    ...job,
    [field]: value,
    problem: job.problem?.includes(`${field} must`) ? undefined : job.problem,
  })
  return useMutation({
    mutationFn: (value: boolean) => api.updateCronJob(id, { [field]: value }),
    onMutate: async (value) => {
      await qc.cancelQueries({ queryKey: ["cron-jobs"] })
      const prev = qc.getQueryData(["cron-jobs"])
      qc.setQueryData(["cron-jobs"], (old: unknown) =>
        Array.isArray(old) ? old.map((j) => ((j as CronJobWire).id === id ? saved(j as CronJobWire, value) : j)) : old,
      )
      return { prev }
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev !== undefined) qc.setQueryData(["cron-jobs"], ctx.prev)
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["cron-jobs"] }),
  })
}
