import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { serveStatic } from '../server.js'

let dir: string
let server: http.Server
let port: number

beforeAll(async () => {
  dir = fs.mkdtempSync(join(tmpdir(), 'hundredfold-frame-page-'))
  fs.mkdirSync(join(dir, 'assets'))
  fs.mkdirSync(join(dir, 'apps'))
  for (const name of ['index.html', 'app-frame.html', 'app-frame.js', 'assets/inter.woff2', 'assets/index.js', 'apps/app-frame.html']) fs.writeFileSync(join(dir, name), name)
  // What a file system that does not tell the cases apart does for every spelling, and another for short names.
  for (const name of ['APP-FRAME.HTML', 'App-Frame.html', 'APP-FR~1.HTM']) fs.linkSync(join(dir, 'app-frame.html'), join(dir, name))
  server = http.createServer((req, res) => {
    if (!serveStatic(req, res, dir)) res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Asked as it is written: a client made for it would tidy the address first. */
function ask(target: string, headers: Record<string, string> = {}): Promise<{ body: string; headers: Record<string, string> }> {
  const lines = Object.entries({ Host: 'gateway.example:8123', ...headers }).map(([name, value]) => `${name}: ${value}`)
  return new Promise((resolve, reject) => {
    let answer = ''
    const socket = connect(port, '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\n${lines.join('\r\n')}\r\nConnection: close\r\n\r\n`))
    socket.on('data', (chunk) => (answer += chunk)).on('error', reject).on('end', () => {
      const [head, ...body] = answer.split('\r\n\r\n')
      const got = head!.split('\r\n').slice(1).map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 2)])
      resolve({ body: body.join('\r\n\r\n'), headers: Object.fromEntries(got) as Record<string, string> })
    })
  })
}

const policyOf = async (target: string, headers?: Record<string, string>) => (await ask(target, headers)).headers['content-security-policy']

describe('the page a custom app runs in', () => {
  it.each(['/app-frame.html', '/app-frame.html?x=1', '//app-frame.html', '/./app-frame.html', '/apps/../app-frame.html', '/APP-FRAME.HTML', '/App-Frame.html', '/APP-FR~1.HTM', '/%61pp-frame.html', '/app-frame%2Ehtml?x=1'])('has its policy, asked for as %s', async (target) => {
    const { body, headers } = await ask(target)
    expect(body).toContain('app-frame.html')
    const policy = headers['content-security-policy']!.split('; ')
    expect(policy).toEqual([
      'sandbox allow-scripts allow-forms allow-modals',
      "default-src 'none'",
      "script-src http://gateway.example:8123/app-frame.js https://gateway.example:8123/app-frame.js blob: 'unsafe-eval'",
      "style-src http://gateway.example:8123/assets/ https://gateway.example:8123/assets/ 'unsafe-inline'",
      'img-src data: blob:',
      'media-src data: blob:',
      'font-src http://gateway.example:8123/assets/ https://gateway.example:8123/assets/ data:',
      'worker-src blob:',
      "connect-src 'none'",
      "frame-src 'none'",
      "object-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      'frame-ancestors http://gateway.example:8123 https://gateway.example:8123',
    ])
    expect(headers['referrer-policy']).toBe('no-referrer')
    expect(headers['x-content-type-options']).toBe('nosniff')
  })

  it.each(['/', '/index.html', '/app-frame.js', '/apps/app-frame.html', '/app-frame.html/', '/app-frame.html/x', '/%zz', '/assets/index.js'])('is the only one that has it, and %s does not', async (target) => {
    const { body, headers } = await ask(target)
    expect(headers['content-security-policy']).toBeUndefined()
    if (!target.startsWith('/apps/')) expect(body).not.toBe('app-frame.html')
  })

  it('has it compressed too', async () => {
    expect(await policyOf('/app-frame.html', { 'Accept-Encoding': 'gzip' })).toContain("connect-src 'none'")
  })

  it('names the gateway as its reader reached it, behind a proxy too', async () => {
    const framedBy = async (headers: Record<string, string>) => (await policyOf('/app-frame.html', headers))!.split('frame-ancestors ')[1]
    expect(await framedBy({ Host: 'Box.Example' })).toBe('http://box.example https://box.example')
    expect(await framedBy({ Host: '192.168.0.9:8123' })).toBe('http://192.168.0.9:8123 https://192.168.0.9:8123')
    expect(await framedBy({ Host: 'box.example', 'X-Forwarded-Proto': 'https' })).toBe('http://box.example https://box.example')
    expect(await framedBy({ Host: '127.0.0.1:8123', 'X-Forwarded-Host': 'box.example', 'X-Forwarded-Proto': 'https' })).toBe('http://box.example https://box.example')
  })

  it.each(["x;script-src *", "x,y", "*", "'self'", "x y", "*.example", '[::1]:8123', 'my_box', 'box.example.', ''])('is framed by nobody at an address no browser takes in a policy: %j', async (host) => {
    const policy = (await policyOf('/app-frame.html', { 'X-Forwarded-Host': host, Host: host === '' ? '' : 'x' }))!
    if (host === 'x,y') return expect(policy).toMatch(/frame-ancestors http:\/\/x https:\/\/x$/)
    expect(policy).toMatch(/frame-ancestors 'none'$/)
    expect(policy).toContain("script-src blob: 'unsafe-eval'; style-src 'unsafe-inline'; ")
  })

  it('may load the fonts of the web build, and no other file', async () => {
    expect((await ask('/assets/inter.woff2')).headers['access-control-allow-origin']).toBe('*')
    for (const target of ['/assets/index.js', '/app-frame.html', '/app-frame.js', '/']) expect((await ask(target)).headers['access-control-allow-origin'], target).toBeUndefined()
  })
})
