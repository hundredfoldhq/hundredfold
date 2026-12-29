/**
 * The builtins pdf.js's legacy build calls without a fallback of its own, which an older web view lacks. They are
 * the ones found by running the library in the oldest web view the native shell is tested on (Chrome 113): a page
 * is drawn there only with both, and a font (so all text) is not drawn without the second, silently, because pdf.js
 * "ignores errors" while building a page's operations. Both are installed where the library runs: in the page before
 * it loads, and at the top of the worker (`pdf-worker.ts`). A builtin that exists is never replaced.
 */
export function installPdfPolyfills(): void {
  const promise = Promise as { withResolvers?: unknown }
  if (typeof promise.withResolvers !== "function") {
    Object.defineProperty(Promise, "withResolvers", {
      configurable: true,
      writable: true,
      value: function withResolvers<T>() {
        let resolve!: (value: T | PromiseLike<T>) => void
        let reject!: (reason?: unknown) => void
        const settled = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject })
        return { promise: settled, resolve, reject }
      },
    })
  }
  const buffers = ArrayBuffer.prototype as { transferToFixedLength?: unknown }
  if (typeof buffers.transferToFixedLength !== "function") {
    Object.defineProperty(ArrayBuffer.prototype, "transferToFixedLength", {
      configurable: true,
      writable: true,
      // pdf.js uses it to hand back a buffer cut to the length it filled; the copy stands in for the move.
      value: function transferToFixedLength(this: ArrayBuffer, length?: number): ArrayBuffer {
        const size = length === undefined ? this.byteLength : length
        const copy = new ArrayBuffer(size)
        new Uint8Array(copy).set(new Uint8Array(this, 0, Math.min(size, this.byteLength)))
        return copy
      },
    })
  }
}
