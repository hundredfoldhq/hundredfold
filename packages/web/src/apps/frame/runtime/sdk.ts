/**
 * `@hundredfold/app` as a frame gives it: the same module the web UI's pages import, with `host` carried to the
 * dashboard. The UI primitives, React and the shared-data handles are the frame's own copies of the same code.
 */
import * as app from '../../sdk/app'
import { host, type PageHost } from '../../sdk/host'
import type { FrameLink } from './link'

export function frameHost(link: FrameLink): PageHost {
  const verb = <T>(name: string, ...args: unknown[]) => link.request({ type: 'verb', verb: name, args }) as Promise<T>
  return {
    state: host.state,
    navigate: host.navigate,
    notify: host.notify,
    onEvent: (type, handler) => {
      link.send({ type: 'listen', event: type })
      return host.onEvent(type, handler)
    },
    todos: {
      list: (filter) => verb('todos.list', filter),
      create: (draft) => verb('todos.create', draft),
      comment: (todoId, body) => verb('todos.comment', todoId, body),
    },
    sessions: { spawn: (request) => verb('sessions.spawn', request) },
    employees: { list: () => verb('employees.list') },
    notes: {
      list: (query) => verb('notes.list', query),
      read: (path) => verb('notes.read', path),
      create: (draft) => verb('notes.create', draft),
    },
    connectors: { send: (connector, message) => verb('connectors.send', connector, message) },
    cron: {
      jobs: () => verb('cron.jobs'),
      runs: (jobId, limit) => verb('cron.runs', jobId, limit),
    },
    knowledge: { search: (query) => verb('knowledge.search', query) },
  }
}

export function frameSdk(appId: string, link: FrameLink): Record<string, unknown> {
  return app.appSdkFor(appId, { ...(app as Record<string, unknown>), host: frameHost(link) })
}
