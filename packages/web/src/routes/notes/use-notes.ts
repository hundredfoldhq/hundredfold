import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { api } from "@/lib/api"
import { queryKeys } from "@/lib/query-keys"
import type { CreateNoteInput } from "./types"

export function useNotes(query = "", enabled = true) {
  return useQuery({
    queryKey: queryKeys.notes.list(query),
    queryFn: () => api.listNotes(query || undefined),
    enabled,
  })
}
export function useNote(path: string | null) {
  return useQuery({
    queryKey: path ? queryKeys.notes.document(path) : ["note", "none"],
    queryFn: () => api.readNote(path!),
    enabled: !!path,
    // Read again each time the note comes to the front: an agent may have written the file, which nothing announces,
    // and saving over old text would lose what it wrote.
    refetchOnMount: "always",
  })
}

export function useCreateNote() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateNoteInput) => api.createNote(input),
    onSuccess: ({ note }) => {
      client.setQueryData(queryKeys.notes.document(note.path), { note })
      void client.invalidateQueries({ queryKey: queryKeys.notes.all })
    },
  })
}
