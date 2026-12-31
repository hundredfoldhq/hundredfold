/**
 * Over plain http there is no `navigator.clipboard`, and the editor then handles no copy, cut or paste at all: a cut
 * took the words and a paste put nothing back. It is given the one call it looks for, which refuses, so that copying
 * goes the older way. Nothing else is added: the app asks for each other call by name.
 */
export function clipboardOverHttp(): void {
  if (navigator.clipboard) return
  const write = () => Promise.reject(new DOMException('There is no clipboard over plain http.', 'NotAllowedError'))
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
}
