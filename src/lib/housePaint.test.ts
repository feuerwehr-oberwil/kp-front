// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { BoardAnno } from '../types'
import type { Camera, House, HouseMark } from './house'
import { placeMarks } from './housePaint'
import { ROTATABLE } from './symbols'

const house: House = { storeys: [{ floor: 0, drawings: [], section: [] }], w: 1, h: 1, pivot: [0.5, 0.5], tileAR: 1 }
const cam: Camera = { cx: 200, cy: 200, s: 300, turn: 1, tilt: 0.5, z: [0], wall: 0 }

it('a mark that points somewhere turns with the house, any other stands upright', () => {
  const layer = document.createElement('div')
  layer.append(document.createElement('div'), document.createElement('div'))
  const [door] = ROTATABLE
  const mark = (anno: Partial<BoardAnno>): HouseMark => ({ id: 'm', floor: 0, at: [0.5, 0.5], anno: { id: 'm', kind: 'symbol', ...anno } as BoardAnno })
  placeMarks(layer, [mark({ symbol: door, rotation: 90 }), mark({ kind: 'resource' })], house, cam, 0, 400)
  const [pointing, upright] = [...layer.children].map((el) => (el as HTMLElement).style.transform)
  const [, down, left] = pointing.slice('matrix('.length).split(',').map(Number)
  expect(down).toBeCloseTo(Math.sin(1) * 0.5)
  expect(left).toBeCloseTo(-Math.sin(1))
  expect(upright).toMatch(/^translate\(.*scale\(1\)$/)
})
