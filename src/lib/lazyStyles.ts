/** How long a stylesheet that did not load waits for its next try. */
const RETRY_MS = 3_000

/**
 * Asks again for a lazy view's stylesheet that did not load, until it is in. Vite asks for it once
 * per page: after an idle warm-up that failed, the view would open without its layout and stay so.
 * Called once at boot (main.tsx), before the first lazy import.
 */
export function installStylesheetRetry() {
  // on `capture`: a failed resource does not bubble
  window.addEventListener('error', ({ target }) => {
    if (!(target instanceof HTMLLinkElement) || target.rel !== 'stylesheet') return
    setTimeout(() => target.replaceWith(target.cloneNode()), RETRY_MS)
  }, true)
}
