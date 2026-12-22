/** Race a promise against a timeout (rejects with a `TimeoutError`) – for work whose own fetch has
 *  no bound, so that a stalled request never holds a form or a list for good. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new DOMException('timeout', 'TimeoutError')), ms)
    p.then(
      (v) => { clearTimeout(t); resolve(v) },
      (e) => { clearTimeout(t); reject(e as Error) },
    )
  })
}
