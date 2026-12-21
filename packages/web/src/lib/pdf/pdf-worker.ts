// The pdf.js worker, made one module with the polyfills it needs ahead of it (see `polyfills.ts`). The library's worker
// registers its message handler as it loads, so the polyfills must be a static import before it, not a later await.
import "@/lib/pdf/install-polyfills"
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs"
