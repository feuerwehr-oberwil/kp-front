import { expect, it, vi } from 'vitest'
import { heldLayers } from './heldLayers'

vi.mock('./basemapSync', () => ({ heldMaps: async () => new Map([['base-air', 'missing']]) }))
vi.mock('../idb', async (real) => ({ ...await real<object>(), idbRead: async (key: string) => key.endsWith('objects') ? { ok: true, value: {} } : { ok: false } }))
vi.mock('../karte/availability', () => ({ cacheProbeable: () => true }))
vi.mock('../compactReference', () => ({ heldLayerFile: async (file: string) => {
  if (file.endsWith('broken')) throw new Error('store')
  return file.endsWith('hydranten') ? new Response('{}') : undefined
} }))

it('tells the maps and the station files, and leaves out what it cannot tell', async () => {
  const geo = (id: string): [string, string] => [id, `/api/reference/geo:${id}`]
  expect([...await heldLayers([geo('hydranten'), geo('leitungen'), geo('broken'), ['hochwasser', null], ['fremd', 'https://example.org/x.json']])])
    .toEqual([['base-air', 'missing'], ['kp-front-station-objects', 'held'], ['hydranten', 'held'], ['leitungen', 'missing']])
})

it('does not read again what it knows to be held', async () => {
  const layers: [string, string][] = [['leitungen', '/api/reference/geo:leitungen'], ['schieber', '/api/reference/geo:schieber']]
  const next = await heldLayers(layers, new Map([['leitungen', 'held'], ['schieber', 'missing']]))
  expect([next.get('leitungen'), next.get('schieber')]).toEqual(['held', 'missing'])
})
