// The sandbox gateway over HTTP, as the operator and as the members the seed signs up.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const DAY = 86_400_000
/** `YYYY-MM-DD`, so many days from today. */
export const dayFrom = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10)

/** The nth working day after today: the seed's plans sit on days that have work hours, whatever day it is run on. */
export function workday(nth) {
  let offset = 0
  for (let left = nth; left > 0;) {
    offset += 1
    if (![0, 6].includes(new Date(Date.now() + offset * DAY).getUTCDay())) left -= 1
  }
  return dayFrom(offset)
}

/** The first Saturday after today, which no schedule works on. */
export const saturday = () => dayFrom(((5 - new Date().getUTCDay() + 7) % 7) + 1)

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function until(what, read, timeout = 30_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(250)
  }
}

/** Calls as one person: `credentials` are the headers that say who. A refusal is an error, with the gateway's words. */
export function clientFor(baseUrl, credentials) {
  /** The cookies of the last answer are kept on the call itself.
   *  @param {string} method @param {string} url @param {unknown} [body] @param {Record<string, string>} [headers] */
  async function call(method, url, body, headers = {}) {
    const response = await fetch(baseUrl + url, {
      method,
      headers: { origin: baseUrl, ...credentials, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${text.slice(0, 300)}`)
    call.cookies = response.headers.getSetCookie()
    return text ? JSON.parse(text) : null
  }
  /** @type {string[]} */
  call.cookies = []
  return call
}

export const operatorHeaders = (home) => ({ authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(home, 'gateway.json'), 'utf8')).token}` })

/** The headers that say a call comes from a session, as one of its agent's tool calls does. */
export async function sessionHeaders({ home, repo }, sessionId) {
  process.env.HUNDREDFOLD_HOME = home
  const identity = await import(pathToFileURL(path.join(repo, 'packages/hundredfold/dist/src/mcp/identity.js')).href)
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: sessionId,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
  }
}

export const WORLD_FILE = 'calendar-check-world.json'
export const readWorld = (home) => JSON.parse(fs.readFileSync(path.join(home, WORLD_FILE), 'utf8'))
