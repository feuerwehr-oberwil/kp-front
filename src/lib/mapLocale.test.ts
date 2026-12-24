import { expect, it } from 'vitest'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appConfig } from '../config/appConfig'
import { mapLocale } from './mapLocale'

const SRC = join(import.meta.dirname, '..')

it('names the canvas and the zoom buttons with the words of the app', () => {
  expect(mapLocale()).toMatchObject({ 'Map.Title': appConfig.copy.navRail.map, 'NavigationControl.ZoomIn': appConfig.copy.nav.zoomIn })
})

// MapLibre falls back to English without a word, on that one map only.
it('every <Map> of the app gets it', () => {
  const files = globSync('**/*.tsx', { cwd: SRC }).filter((f) => !f.endsWith('.test.tsx'))
    .map((f) => ({ f, code: readFileSync(join(SRC, f), 'utf8') }))
    .map(({ f, code }) => ({ f, maps: code.match(/<Map\s/g)?.length ?? 0, named: code.split('locale={mapLocale()}').length - 1 }))
  expect(files.filter((x) => x.maps).length).toBeGreaterThan(0)
  expect(files.filter((x) => x.maps !== x.named)).toEqual([])
})
