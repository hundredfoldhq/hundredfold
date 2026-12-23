import { useMutation, useQuery } from '@tanstack/react-query'
import { fetchAccountBoost, startAccountBoost, stopAccountBoost, type AccountBoostResponse } from '@/lib/api-account-boost'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/lib/query-keys'

/**
 * The account boost and the accounts it can name. Read again every minute, so a boost that ended by itself, or one that paused at
 * its account's limit, shows as it is; advisory otherwise: a gateway without the route leaves the control out.
 */
export function useAccountBoost() {
  // The app's own client, named outright: the Settings page also renders where no provider is mounted around it.
  return useQuery({
    queryKey: queryKeys.accountBoost,
    queryFn: fetchAccountBoost,
    retry: false,
    staleTime: 15_000,
    refetchInterval: 60_000,
  }, queryClient)
}

const remember = (next: AccountBoostResponse) => queryClient.setQueryData(queryKeys.accountBoost, next)

/** Turns the boost on for an account, replacing one that is on. `endsAt` absent: until the account's reset. */
export function useStartAccountBoost() {
  return useMutation({
    mutationFn: (input: { account: string; endsAt?: string }) => startAccountBoost(input.account, input.endsAt),
    onSuccess: remember,
  }, queryClient)
}

export function useStopAccountBoost() {
  return useMutation({ mutationFn: stopAccountBoost, onSuccess: remember }, queryClient)
}
