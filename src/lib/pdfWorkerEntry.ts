/**
 * The pdf.js WORKER's boot shim: polyfills first, then the real worker code. pdf.js loads its
 * worker from a bare URL, so a main-thread polyfill can never reach it — this module IS the
 * worker (lib/pdfRaster imports it `?worker&url` and hands the bundled URL to
 * `GlobalWorkerOptions.workerSrc`), and Vite bundles the polyfills and the 1.3 MB worker
 * into one asset. The LEGACY worker, like the main side: the modern one throws on any browser older
 * than about a year (lib/pdfPolyfills has the list).
 */
import './pdfPolyfills'
import 'pdfjs-dist/legacy/build/pdf.worker.min.mjs'
