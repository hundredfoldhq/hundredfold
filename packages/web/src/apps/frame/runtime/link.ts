/**
 * The frame's end of the port: requests that the dashboard answers, the shared-data socket, and the calls a page makes
 * to its own server functions. Everything an app's page reaches outside its frame goes through here.
 */
import { AppSdkError } from '../../sdk/errors'
import type { SharedStoreDeps } from '../../shared-store'
import type { FrameRequest, FrameResponse, FromFrame, ToFrame } from '../protocol'

type Socket = ReturnType<SharedStoreDeps['openSocket']>

type Send = (message: FromFrame) => void
type Request = (message: FrameRequest) => Promise<unknown>

/** Requests the dashboard answers with a `reply` of the same id. */
function requests(send: Send) {
  let nextId = 0
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()

  const request: Request = (message) => {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject })
      try {
        send({ ...message, id })
      } catch (error) {
        // An argument that cannot be copied (a function, a DOM node) never leaves the frame.
        waiting.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  function reply(message: Extract<ToFrame, { type: 'reply' }>): void {
    const pending = waiting.get(message.id)
    if (!pending) return
    waiting.delete(message.id)
    if (!message.error) return pending.resolve(message.value)
    const error = new AppSdkError(message.error.message)
    error.name = message.error.name
    pending.reject(error)
  }

  return { request, reply }
}

/** The shared-data socket, as the store expects one, with the dashboard at the other end. */
function sharedSockets(send: Send) {
  let nextSocket = 0
  const sockets = new Map<number, Socket>()

  function open(): Socket {
    const number = ++nextSocket
    const socket: Socket = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      close: () => {
        sockets.delete(number)
        send({ type: 'socket', socket: number, action: 'close' })
      },
    }
    sockets.set(number, socket)
    send({ type: 'socket', socket: number, action: 'open' })
    return socket
  }

  function socketEvent(message: Extract<ToFrame, { type: 'socket' }>): void {
    const socket = sockets.get(message.socket)
    if (!socket) return
    if (message.event === 'open') socket.onopen?.(new Event('open'))
    else if (message.event === 'message') socket.onmessage?.(new MessageEvent('message', { data: message.data }))
    else {
      sockets.delete(message.socket)
      socket.onclose?.(new CloseEvent('close'))
    }
  }

  return { open, socketEvent }
}

function answered(value: unknown): Response {
  const { status, body } = value as FrameResponse
  return new Response([204, 205, 304].includes(status) ? null : body, { status, headers: { 'content-type': 'application/json' } })
}

/** The store's two ways to the gateway. The dashboard knows which app's they are; the address given here is not sent. */
function sharedDeps(request: Request, openSocket: () => Socket): SharedStoreDeps {
  return {
    openSocket,
    post: async (path, body) => answered(await request({ type: 'write', key: decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)), op: body })),
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
  }
}

/**
 * The page's `fetch`. A server function's stub posts to its app's call address; the frame has no network, so that one
 * request is carried by the dashboard and every other is refused.
 */
function appFetch(appId: string, request: Request) {
  const call = new RegExp(`^/api/apps/${appId}/call/([^/?#]+)$`)
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const fn = call.exec(url)?.[1]
    if (!fn || init?.method?.toUpperCase() !== 'POST' || typeof init.body !== 'string') {
      throw new TypeError(`an app's page cannot fetch ${url} in the installed app: do it in a server function`)
    }
    return answered(await request({ type: 'call', fn: decodeURIComponent(fn), body: init.body }))
  }
}

export function createLink(port: Pick<MessagePort, 'postMessage'>) {
  const send: Send = (message) => port.postMessage(message)
  const { request, reply } = requests(send)
  const { open, socketEvent } = sharedSockets(send)
  return { send, request, reply, socketEvent, shared: sharedDeps(request, open), fetchFor: (appId: string) => appFetch(appId, request) }
}

export type FrameLink = ReturnType<typeof createLink>
