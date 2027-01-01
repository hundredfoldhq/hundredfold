// An agent at a real gateway, for the note's browser tests.
import { spawn } from 'node:child_process'
import path from 'node:path'

/** An agent's own note tools, served to it as to any chat: the gateway's MCP server, bound to one of the sandbox's chats. */
export function noteTools(chat: string) {
  const server = spawn(process.execPath, [
    path.resolve('packages/hundredfold/dist/src/mcp/server-entry.js'),
    '--hundredfold-home', process.env.HUNDREDFOLD_VERIFY_HOME!, '--hundredfold-session-id', chat,
    '--hundredfold-gateway-url', process.env.HUNDREDFOLD_VERIFY_BASE_URL!,
  ], { env: { PATH: process.env.PATH, HOME: process.env.HOME, HUNDREDFOLD_HOME: process.env.HUNDREDFOLD_VERIFY_HOME }, stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map<number, (result: { isError?: boolean; content: Array<{ text: string }> }) => void>()
  let held = ''
  server.stdout.on('data', (chunk) => {
    const lines = (held + chunk).split('\n')
    held = lines.pop()!
    for (const line of lines.filter(Boolean)) {
      const { id, result } = JSON.parse(line)
      waiting.get(id)?.(result)
    }
  })
  let sent = 0
  const ask = (method: string, params: unknown) => new Promise<{ isError?: boolean; content: Array<{ text: string }> }>((done) => {
    waiting.set(++sent, done)
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: sent, method, params })}\n`)
  })
  return {
    start: () => ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'note-page-test', version: '1' } }),
    call: async (name: string, args: Record<string, unknown>) => {
      const result = await ask('tools/call', { name, arguments: args })
      return { refused: result.isError === true, text: result.content[0]!.text }
    },
    stop: () => void server.kill(),
  }
}
