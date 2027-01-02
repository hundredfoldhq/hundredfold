import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api } from "@/lib/api"
import type { CronJobWire } from "./shared"

type Field = "enabled" | "todo" | "runIfMissed" | "runEveryMissed" | "missedMaxAgeDays"

/** Saves one setting of a job, showing it at once and putting it back if the gateway refuses. `null` goes back to the default. */
export function useJobSetting<V extends boolean | number | null = boolean>(id: string, field: Field) {
  const qc = useQueryClient()
  // The save answers what `problem` says about its own field; what it says about another, joined by "; ", still stands.
  const saved = (job: CronJobWire, value: V): CronJobWire => ({
    ...job,
    [field]: value ?? undefined,
    problem: job.problem?.split("; ").filter((part) => !part.includes(`${field} must`)).join("; ") || undefined,
  })
  return useMutation({
    mutationFn: (value: V) => api.updateCronJob(id, { [field]: value }),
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
