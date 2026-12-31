// `fetch` for the app's own page and MapLibre's worker.
const OUTSIDE = /^https:\/\/((?:(?:[a-d]|tiles-[a-d])\.)?(?:basemaps\.cartocdn\.com|tile\.openstreetmap\.org|[a-c]\.tile\.opentopomap\.org|server\.arcgisonline\.com|(?:wmts|vectortiles)\.geo\.admin\.ch|geowms\.bl\.ch)\/.*|api3\.geo\.admin\.ch\/rest\/services\/profile\.json\?.*)$/

/**
 * · A map tile or a height profile goes through the app's proxy, which keeps it (KpRules · outside). The request's
 *   cache mode is the page's wish to the browser's worker, so it travels as a header.
 * · WebKit hands a FormData or Blob body to no scheme handler: it is sent as plain bytes.
 * · `keepalive` requests do not reach a scheme handler either; the proxy finishes those itself.
 */
export function appFetch(plain: typeof fetch): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : null
    const url = request?.url ?? String(input)
    const outside = OUTSIDE.exec(url)
    if (outside) {
      const mode = init?.cache ?? request?.cache
      const headers = mode === 'reload' ? { 'X-Kp-Tile': 'keep' } : mode === 'no-store' ? { 'X-Kp-Tile': 'only' } : undefined
      return plain(`/__kp/t/${outside[1]}`, { headers, signal: init?.signal ?? request?.signal })
    }
    if (!init) return plain(input)
    const { keepalive, ...rest } = init
    if (!keepalive && (rest.body == null || typeof rest.body === 'string')) return plain(input, init)
    const headers = new Headers(rest.headers ?? request?.headers)
    if (keepalive) headers.set('X-Kp-Finish', '1')
    if (rest.body != null && typeof rest.body !== 'string') {
      const packed = new Response(rest.body)
      const type = packed.headers.get('content-type')
      if (type && !headers.has('content-type')) headers.set('Content-Type', type)
      rest.body = await packed.arrayBuffer()
    }
    return plain(input, { ...rest, headers })
  }
}
