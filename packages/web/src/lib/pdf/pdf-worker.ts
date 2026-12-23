// The pdf.js worker, made one module with the polyfills it needs ahead of it (see `polyfills.ts`). The library's worker
// registers its message handler as it loads, so the polyfills must be a static import before it, not a later await.
import "@/lib/pdf/install-polyfills"
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs"

// The page asks a worker it has not heard from whether it is still there: a worker that closed itself fires no event.
self.addEventListener("message", (event: MessageEvent) => {
  const ping = (event.data as { hundredfoldPing?: number } | null)?.hundredfoldPing
  if (ping !== undefined) self.postMessage({ hundredfoldPong: ping })
})
