import { installPdfPolyfills } from "@/lib/pdf/polyfills"

// A module of its own so that the worker entry can import it ahead of the library: imports run in order.
installPdfPolyfills()
