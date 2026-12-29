import { useEffect, useReducer, useRef } from "react"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query"
import type { ChatChangedEvent, ChatStateWire, GatewayEvent } from "@hundredfold/gateway-events"
import { useGateway } from "@/hooks/use-gateway"
import { accountsApi, type MemberChatListWire, type MemberChatOpenWire, type MemberChatWire } from "@/lib/accounts-api"
import { ended, isRunning, joinRead, NO_WORDS, superseded, withDelta, withoutReadWords, type LiveWords } from "./member-chat-live"

/* The member's own employees' chats, as the member routes give them (call C95). One key family, so a change anywhere reads the lists again.
 * Nothing polls: the socket tells the screens what changed (`chat:changed`, `chat:delta`), and they read again when it reconnects and
 * when the page comes back into view, since a frame can be missed. */

const ROOT = ["member", "chats"] as const
/** Changes of one chat that come close together are read once. */
const READ_AFTER_MS = 300
/** A turn that ended is read at once. */
const ENDED_READ_AFTER_MS = 80
export const chatListKey = (archived: boolean) => [...ROOT, "list", archived] as const
export const chatKey = (id: string) => [...ROOT, "one", id] as const

/** What a read of one chat is: its page of words, and when the read was sent (to tell it from the words heard since). */
export type MemberChatRead = MemberChatOpenWire & { readStartedAt: number }

/** Always read again on opening and on coming back into view: nothing polls, and a screen that was not mounted heard no frame. */
const FRESH = { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true } as const

/** The member's chats, a page at a time (the gateway pages on when one was last used and its id). */
export function useMemberChatList(archived: boolean) {
  useMemberChatFeed()
  return useInfiniteQuery({
    queryKey: chatListKey(archived),
    queryFn: ({ pageParam }) => accountsApi.listMemberChats({ archived, before: pageParam ?? undefined }),
    initialPageParam: null as MemberChatListWire["next"],
    getNextPageParam: (last) => last.next,
    retry: false,
    ...FRESH,
  })
}

/** One chat and its words. */
export function useMemberChat(id: string) {
  return useQuery({
    queryKey: chatKey(id),
    queryFn: async (): Promise<MemberChatRead> => {
      const readStartedAt = Date.now()
      return { ...(await accountsApi.openMemberChat(id)), readStartedAt }
    },
    retry: false,
    ...FRESH,
  })
}

type ListData = InfiniteData<MemberChatListWire, MemberChatListWire["next"]>

/** A chat as the frame says it now stands: every field it carries, and no `error` when it carries none. */
function stood(chat: MemberChatWire, state: ChatStateWire): MemberChatWire {
  const { error, ...rest } = state
  const next: MemberChatWire = { ...chat, ...rest }
  if (error === undefined) delete next.error
  else next.error = error
  return next
}

/** What a chat that changed does to what is read, with no request: the rows and the open chat say how it stands now. */
function patchChat(qc: QueryClient, id: string, state: ChatStateWire | "gone"): void {
  qc.setQueriesData<ListData>({ queryKey: [...ROOT, "list"] }, (data) => data && {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      chats: state === "gone" ? page.chats.filter((chat) => chat.id !== id) : page.chats.map((chat) => (chat.id === id ? stood(chat, state) : chat)),
    })),
  })
  if (state !== "gone") qc.setQueryData<MemberChatRead>(chatKey(id), (read) => read && { ...read, chat: stood(read.chat, state) })
}

/** Reads again what a frame cannot say, once for a run of frames: the lists, and the chats named. An ended turn is read at once. */
function readScheduler(qc: QueryClient) {
  let due: { timer: ReturnType<typeof setTimeout>; at: number; lists: boolean; chats: Set<string> } | null = null
  return {
    read(chat: string, lists: boolean, ended: boolean): void {
      const wait = ended ? ENDED_READ_AFTER_MS : READ_AFTER_MS
      const at = Date.now() + wait
      const pending = due ?? { timer: undefined as never, at, lists: false, chats: new Set<string>() }
      pending.lists ||= lists
      pending.chats.add(chat)
      if (due && due.at <= at) return
      if (due) clearTimeout(due.timer)
      pending.at = at
      pending.timer = setTimeout(() => {
        due = null
        if (pending.lists) void qc.invalidateQueries({ queryKey: [...ROOT, "list"] })
        for (const id of pending.chats) void qc.invalidateQueries({ queryKey: chatKey(id) })
      }, wait)
      due = pending
    },
    cancel(): void {
      if (due) clearTimeout(due.timer)
      due = null
    },
  }
}

/** `readAt` is when the latest read taken in was sent (a frame patches the cached read into a new object, so it is told by this and not by identity); `since` is when this view began to listen to the chat: a read sent before it is older than the words it could have heard. */
interface Heard { chat?: string; words: LiveWords; readAt?: number; since?: number }

const listedRow = (qc: QueryClient, id: string): MemberChatWire | undefined => {
  for (const [, data] of qc.getQueriesData<ListData>({ queryKey: [...ROOT, "list"] })) {
    for (const page of data?.pages ?? []) {
      const row = page.chats.find((chat) => chat.id === id)
      if (row) return row
    }
  }
  return undefined
}

/**
 * What a changed chat needs read again, or undefined for nothing: the lists, for what a patch cannot do (a chat they do not hold yet, a
 * turn that ended, one that moved between the active and archived lists however the frame names it), and the chat for new stored words.
 */
function readFor(row: MemberChatWire | undefined, action: string, state: ChatStateWire): { lists: boolean } | undefined {
  const moved = !!row && row.archived !== state.archived
  if (action === "updated" && !moved) return undefined
  return { lists: !isRunning(state.status) || !row || moved || action === "created" }
}

/** A `chat:changed` frame put where it is read; returns what is heard of the open chat after it. */
function takeChange(qc: QueryClient, scheduler: ReturnType<typeof readScheduler>, heard: Heard, payload: ChatChangedEvent): Heard {
  if (payload.action === "deleted") {
    patchChat(qc, payload.id, "gone")
    scheduler.read(payload.id, true, true)
    return payload.id === heard.chat ? { ...heard, words: NO_WORDS } : heard
  }
  const { id, action, ...state } = payload
  const row = listedRow(qc, id)
  // A chat that closes under a page that has it open: the frame says it is closed and not why (an employee removed in another tab, a failed check), so it is read again.
  const closing = state.closed && qc.getQueryData<MemberChatRead>(chatKey(id))?.chat.closed === false
  patchChat(qc, id, state)
  const over = !isRunning(state.status)
  const again = readFor(row, action, state)
  if (again) scheduler.read(id, again.lists, over)
  else if (closing) scheduler.read(id, true, true)
  // A turn that is over, or begins, leaves its words on screen until a read sent after it has arrived.
  return id === heard.chat && (over || action === "started") ? { ...heard, words: ended(heard.words, Date.now()) } : heard
}

/** One frame put where it is read; returns what is heard of the open chat after it. */
function takeFrame(qc: QueryClient, scheduler: ReturnType<typeof readScheduler>, heard: Heard, frame: GatewayEvent): Heard {
  if (frame.event === "chat:changed") return takeChange(qc, scheduler, heard, frame.payload)
  if (frame.event === "chat:delta" && frame.payload.id === heard.chat) return { ...heard, words: withDelta(heard.words, frame.payload) }
  return heard
}

/**
 * What the member's socket says of their own chats. Each frame is put where it is read: the rows and the open chat change at once, the
 * words of a running turn are joined as they come (returned for the chat that is open), and a request is made only for what a frame
 * cannot say (a chat not listed yet, the stored words of a turn that began or ended), once for a run of frames, never for a delta.
 * `open` is the chat on screen, if any, and `read` the latest read of it: once that read holds the words heard, they are let go for good.
 */
export function useMemberChatFeed(open?: string, read?: MemberChatRead): LiveWords {
  const queryClient = useQueryClient()
  const { subscribe, connectionSeq } = useGateway()
  const [, render] = useReducer((n: number) => n + 1, 0)
  const heard = useRef<Heard>({ words: NO_WORDS })

  // When the view began listening to this chat, taken as it renders: a read of the chat made after that is of the turn that runs now.
  const listening = useRef<{ chat?: string; at: number }>({ at: Date.now() })
  if (listening.current.chat !== open) listening.current = { chat: open, at: Date.now() }

  useEffect(() => {
    heard.current = { chat: open, words: NO_WORDS, since: listening.current.at }
    render()
  }, [open])

  useEffect(() => {
    const scheduler = readScheduler(queryClient)
    const off = subscribe((frame) => {
      heard.current = takeFrame(queryClient, scheduler, heard.current, frame)
      render()
    })
    return () => {
      off()
      scheduler.cancel()
    }
  }, [subscribe, queryClient])

  // A frame can be missed while the socket is down: when it is back, everything on screen is read again.
  const seen = useRef(connectionSeq)
  useEffect(() => {
    if (seen.current === connectionSeq) return
    seen.current = connectionSeq
    // Frames may have been missed, so what was heard may be over: it stays until the read sent now has arrived.
    heard.current = { ...heard.current, words: ended(heard.current.words, Date.now()) }
    void queryClient.invalidateQueries({ queryKey: ROOT })
  }, [connectionSeq, queryClient])

  if (heard.current.chat !== open) return NO_WORDS
  // What a read sent after a turn ended holds is no longer live: dropped here, so that it does not come back with a later read.
  heard.current.words = superseded(heard.current.words, read)
  // A read made while the turn ran holds the words so far, which no frame of a chat opened mid-turn can: joined once, by block and offset.
  if (read && read.readStartedAt !== heard.current.readAt && read.chat.id === open && read.readStartedAt >= (heard.current.since ?? 0)) {
    heard.current.readAt = read.readStartedAt
    if (read.liveStream) heard.current.words = joinRead(heard.current.words, read.liveStream, read.readStartedAt)
    else if (!isRunning(read.chat.status)) heard.current.words = withoutReadWords(heard.current.words, read.readStartedAt)
  }
  return heard.current.words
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
