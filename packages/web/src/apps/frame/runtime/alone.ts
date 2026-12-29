/**
 * What only the dashboard's own window may hold: the shell's bridge, the key its IPC asks for, and the IPC itself. A
 * shell keeps them out of this frame by how it sets up its web view, which is the web view's to honour and which an
 * update could change. So the frame looks for itself, before it takes a port or any app code.
 */
const SHELL_ONLY = ['__HUNDREDFOLD_NATIVE__', '__TAURI_INTERNALS__', '__TAURI__', 'ipc'] as const

export function shellReaches(frame: object): boolean {
  return SHELL_ONLY.some((name) => name in frame)
}
