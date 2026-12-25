// A page's breakpoints are container queries (docs/ui-conventions · Split view). A browser of the
// build target without them (Safari 15.4, Chrome 98) drops the whole block, so each
// `@container page (…)` is written once more as a media query that only such a browser reads: it has
// no split view (lib/useSplit), and its page is as wide as the screen.
const NO_CONTAINERS = 'not (container-type: inline-size)'

/** The PostCSS plugin (vite.config · css). A stylesheet another module `composes: … from` is read
 *  without plugins and carries the block itself: that one stays as it is. */
export function containerFallback() {
  return {
    postcssPlugin: 'kp-container-fallback',
    AtRule: {
      container(rule, { AtRule }) {
        const next = rule.next()
        if (!rule.params.startsWith('page ') || (next?.type === 'atrule' && next.name === 'supports')) return
        const supports = new AtRule({ name: 'supports', params: NO_CONTAINERS })
        const media = new AtRule({ name: 'media', params: rule.params.slice('page '.length) })
        media.append(rule.clone().nodes)
        supports.append(media)
        rule.after(supports)
      },
    },
  }
}

/** The first `@container page` of an emitted stylesheet that no fallback follows, or null. */
export function containerWithoutFallback(css) {
  for (const m of css.matchAll(/@container page[^{]+\{/g)) {
    let i = m.index + m[0].length
    for (let depth = 1; depth && i < css.length; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0
    // (the minifier spells the two conditions differently, so only the block itself is asked for)
    if (!/^\s*@supports not \(container-type:\s*inline-size\)\s*\{\s*@media/.test(css.slice(i, i + 80))) return m[0]
  }
  return null
}
