import { requestHeaderName } from '@/lib/codename'
import { write } from './request'

export interface HostSessionSpawn {
  prompt: string
  /** An employee from the org. Omitted, the session runs on gateway defaults. */
  employee?: string
  engine?: string
  model?: string
}

export interface HostSession {
  id: string
  engine: string
  employee: string | null
  status: string
  title: string | null
}

export interface HostSessionVerbs {
  spawn(request: HostSessionSpawn): Promise<HostSession>
}

export const sessions: HostSessionVerbs = {
  spawn(spawnRequest) {
    // This verb is only an app's door, and says so: the gateway then keeps the chat's name rather than sending the
    // prompt out for a title. It is a header the SDK sets, so nothing in the request can take it off.
    return write<HostSession>('sessions.spawn', '/api/sessions', spawnRequest, { [requestHeaderName('caller-kind')]: 'page' })
  },
}
