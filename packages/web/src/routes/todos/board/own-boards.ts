import { useCallback } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { MEMBER_BOARDS_KEY } from "@/hooks/use-principal"
import { boardApi } from "@/lib/board-api"
import { raiseNotice } from "@/lib/notices"
import { useSwitchBoard } from "./board-location"

/** Go to a board that has just been made, once the board list knows it. */
export function useOpenOwnBoard() {
  const qc = useQueryClient()
  const switchBoard = useSwitchBoard()
  return useCallback(async (department: string) => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["departments"] }),
      qc.invalidateQueries({ queryKey: MEMBER_BOARDS_KEY }),
    ])
    switchBoard({ kind: "department", slug: department })
  }, [qc, switchBoard])
}

/** The personal board is made the first time someone goes to it. */
export function useMakePersonalBoard() {
  const openBoard = useOpenOwnBoard()
  return useMutation({
    mutationFn: async () => openBoard((await boardApi.personal()).department),
    onError: (error) => raiseNotice({ title: "Your personal board could not be opened", description: error.message, level: "error" }),
  })
}
