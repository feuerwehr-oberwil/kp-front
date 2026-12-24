// The landing pages' srcset lists are written out in site/index.template.html, the files they
// name come from site/capture.mjs (`DEVICES.*.widths`). A width changed on one side only would
// serve a missing picture to exactly the screens that pick it – this finds that before a visitor.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const pages = ['index.html', 'fr/index.html', 'it/index.html', 'rm/index.html', 'en/index.html']

describe('landing page pictures', () => {
  it.each(pages)('%s names only picture files that exist', (page) => {
    const html = readFileSync(join('site', page), 'utf8')
    const urls = [...html.matchAll(/\s(?:src|srcset)="([^"]+)"/g)]
      .flatMap(([, value]) => value.split(',').map((candidate) => candidate.trim().split(/\s+/)[0]))
      .filter((url) => url.includes('shots/'))
    expect(urls.length).toBeGreaterThan(50)
    const missing = urls.filter((url) => !existsSync(join('site', dirname(page), url)))
    expect(missing).toEqual([])
  })

  // capture.mjs writes both; a picture renewed by hand on one side only is the old app in the other
  it.each([['wide', 'tablet'], ['narrow', 'phone']])('the install window shows the same picture as the page (%s)', (name, device) => {
    expect(readFileSync(`public/screenshots/${name}.webp`).equals(readFileSync(`site/shots/${device}/karte.webp`))).toBe(true)
  })
})
