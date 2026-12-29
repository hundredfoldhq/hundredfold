// Gateway only: the `.server` name keeps this file, and the `node:` module it imports, out of the page. The browser build
// leaves it out and refuses the app if the page reaches it.

import { connect } from 'node:net'

/** Whether something accepts a connection at the printer's address. A label printer answers on its own port, so the
 *  address is `http://host:port`; without a port the scheme's own is used. */
export function isPrinterReachable(address: string, timeoutMs = 5_000): Promise<boolean> {
  return new Promise((resolve) => {
    let url: URL
    try {
      url = new URL(address)
    } catch {
      return resolve(false)
    }
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80)
    const socket = connect({ host: url.hostname, port, timeout: timeoutMs })
    const finish = (reachable: boolean) => {
      socket.destroy()
      resolve(reachable)
    }
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}
