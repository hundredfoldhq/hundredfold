import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { accountsApi, type MemberChatListWire } from "@/lib/accounts-api"

/* The member's own employees' chats, as the member routes give them (call C95). One key family, so a change anywhere reads the lists again. */

const ROOT = ["member", "chats"] as const
const POLL_MS = 3000
export const chatListKey = (archived: boolean) => [...ROOT, "list", archived] as const
export const chatKey = (id: string) => [...ROOT, "one", id] as const

/** The member's chats, a page at a time (the gateway pages on when one was last used and its id). */
export function useMemberChatList(archived: boolean) {
  return useInfiniteQuery({
    queryKey: chatListKey(archived),
    queryFn: ({ pageParam }) => accountsApi.listMemberChats({ archived, before: pageParam ?? undefined }),
    initialPageParam: null as MemberChatListWire["next"],
    getNextPageParam: (last) => last.next,
    retry: false,
    refetchInterval: (q) => (q.state.data?.pages.some((page) => page.chats.some((chat) => chat.status === "running" || chat.status === "waiting")) ? POLL_MS : false),
  })
}

/**
 * One chat and its words. While it runs or has a word waiting it is read again every few seconds: the frames the gateway sends a member's
 * socket for their chats (`chat:changed`, `chat:delta`) are not in the shared registry the web client decodes, so it would drop them.
 */
export function useMemberChat(id: string) {
  return useQuery({
    queryKey: chatKey(id),
    queryFn: () => accountsApi.openMemberChat(id),
    retry: false,
    refetchInterval: (q) => (q.state.data?.chat.status === "running" || q.state.data?.messages.some((message) => message.queued) ? POLL_MS : false),
  })
}

/** What changing a chat does: the chat and every list read it again. */
export function useChatChanges(id?: string) {
  const queryClient = useQueryClient()
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [...ROOT, "list"] }),
      id ? queryClient.invalidateQueries({ queryKey: chatKey(id) }) : Promise.resolve(),
    ])
  }
  return {
    start: useMutation({ mutationFn: ({ employee, prompt }: { employee: string; prompt: string }) => accountsApi.startMemberChat(employee, prompt), onSuccess: refresh }),
    write: useMutation({ mutationFn: ({ chat, message }: { chat: string; message: string }) => accountsApi.writeInMemberChat(chat, message), onSuccess: refresh }),
    stop: useMutation({ mutationFn: (chat: string) => accountsApi.stopMemberChat(chat), onSuccess: refresh }),
    archive: useMutation({ mutationFn: (chat: string) => accountsApi.archiveMemberChat(chat), onSuccess: refresh }),
  }
}
