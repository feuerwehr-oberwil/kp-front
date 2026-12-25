/**
 * The two functions pdf.js v6.5 needs and does not bring along, not even in its LEGACY build.
 *
 * The app runs `pdfjs-dist/legacy/build/`: the same code with core-js inside, for the browsers the
 * fleet actually has. It covers everything that broke plans here before (`Map.getOrInsertComputed` on a
 * Samsung phone 08.09., `Promise.try`, `Iterator`, `Uint8Array.toHex`, `Math.sumPrecise` 25.12.2026) and
 * stops at Chrome 118 / Safari 17.4. These two carry it to WebKit 16.4 and Chrome 111:
 *
 * - `Promise.withResolvers` (Chrome 119, Safari 17.4) – every document open.
 * - `ArrayBuffer.prototype.transferToFixedLength` (Chrome 114, Safari 17.4) – every page. Silent:
 *   pdf.js logs a warning and draws what it has, so a sheet comes out with parts missing.
 *
 * Installed only where missing, and imported by BOTH sides: by lib/pdfRaster before the pdf.js chunk
 * resolves, and by lib/pdfWorkerEntry, the module the worker boots through.
 */

const P = Promise as unknown as { withResolvers?<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } }
if (typeof P.withResolvers !== 'function') {
  P.withResolvers = <T>() => {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }
}

// A copy, where the real one hands the memory over: pdf.js only reads the result.
const B = ArrayBuffer.prototype as ArrayBuffer & { transferToFixedLength?(length?: number): ArrayBuffer }
if (typeof B.transferToFixedLength !== 'function') {
  B.transferToFixedLength = function (this: ArrayBuffer, length = this.byteLength) {
    const out = new Uint8Array(length)
    out.set(new Uint8Array(this, 0, Math.min(length, this.byteLength)))
    return out.buffer
  }
}

export {}
