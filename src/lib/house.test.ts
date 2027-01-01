import { describe, expect, it } from 'vitest'
import type { BoardAnno, Trupp } from '../types'
import type { FloorPackView } from './floorPackBinding'
import { packBuildingDoc } from './floorPackBinding'
import {
  busiestStorey, cameraFromAbove, houseCamera, houseInk, houseMarks, houseTrail, houseOf, onPlane, pictureSide, PICTURE_PIXELS, PICTURE_SIDE,
  HOUSE_VIEW, NEAREST, pointUnder, project, SHARP_PIXELS, SHARP_SIDE, storeyAt, storeyDots, viewCamera, viewHolding, type HouseStorey,
} from './house'

const FLOORS = [-1, 0, 1, 2]
const view = (joined = true): FloorPackView => ({
  floors: FLOORS.map((index) => ({ page: index + 1, index, name: null })), aspect: 1.4, fit: null, frame: [0, 0, 1, 1], joined,
  tiles: Object.fromEntries(FLOORS.map((f) => [f, [{ url: `/p${f}`, clip: [0, 0, 1, 1], shift: [0, 0], part: 0, name: null }]])),
})
const building = packBuildingDoc(view(), [0, 0, 1, 1], 'b')!
const house = houseOf(building, view())!
const lane = { left: 100, top: 50, right: 900, bottom: 650 }
const corners = ({ drawings: [d] }: HouseStorey) => { const [o, x, y] = d.corners; return [[o, x, [x[0] + y[0] - o[0], x[1] + y[1] - o[1]] as [number, number], y]] }

describe('which Gebäude is offered as a house', () => {
  it('a plan pack whose drawings are all joined, lowest storey first', () => {
    expect(house.storeys.map((s) => s.floor)).toEqual(FLOORS)
  })
  it('not one with a storey placed by guess, without a plan, or drawn from an outline', () => {
    expect(houseOf(building, view(false))).toBeNull()
    const gap = view()
    gap.tiles = { ...gap.tiles, 1: [] }
    expect(houseOf(building, gap)).toBeNull()
    expect(houseOf({ ...building, pack: undefined }, view())).toBeNull()
    expect(houseOf({ ...building, floors: [0] }, view())).toBeNull()
  })
})

describe('the camera', () => {
  it('keeps the whole house in the free area at every angle, whichever storey is open', () => {
    for (const open of FLOORS) for (let turn = -3; turn < 3; turn += 0.37) {
      const cam = houseCamera(house, lane, turn, open)
      house.storeys.forEach((s, i) => corners(s)[0].forEach((p) => {
        const [x, y] = project(cam, house, p, cam.z[i])
        expect(x).toBeGreaterThan(lane.left - 1); expect(x).toBeLessThan(lane.right + 1)
        expect(y).toBeGreaterThan(lane.top - 1); expect(y).toBeLessThan(lane.bottom + 1)
      }))
    }
  })
  it('still shows a house on a phone held sideways', () => {
    const cam = houseCamera(house, { left: 350, top: 80, right: 690, bottom: 150 }, -0.6, 0)
    expect(cam.s).toBeGreaterThan(40)
  })
  it('starts where the Karte shows the tile', () => {
    const cam = cameraFromAbove(house, [300, 200], [340, 230])
    expect(project(cam, house, [0, 0], 0).map(Math.round)).toEqual([300, 200])
    expect(project(cam, house, [1, 0], 0).map(Math.round)).toEqual([340, 230])
  })
  it('a tap opens the storey it lies on, and the open one wins where it is seen', () => {
    const cam = houseCamera(house, lane, -0.6, 0)
    const middle = (floor: number) => project(cam, house, house.pivot, cam.z[FLOORS.indexOf(floor)])
    expect(storeyAt(cam, house, middle(0), 0, corners)).toBe(0)
    expect(storeyAt(cam, house, middle(2), 0, corners)).toBe(2)
    expect(storeyAt(cam, house, [0, 0], 0, corners)).toBeNull()
  })
})

const marks: BoardAnno[] = [
  { id: 'f', kind: 'symbol', symbol: 'Feuer', x: 0.5, y: 0.5, floor: 0, floorFrom: 0, floorTo: 1 },
  { id: 's', kind: 'symbol', symbol: 'Feuer', x: 0.2, y: 0.5, floor: 0 },
  { id: 't', kind: 'resource', text: 'Trupp 1', truppId: 'a', x: 0.5, y: 0.5, floor: 2, color: '#1f6feb' },
]

describe('coming near', () => {
  const at: [number, number] = [420, 300]
  it('what the finger took stays under it, however near and turned', () => {
    const point = pointUnder(house, viewCamera(house, lane, HOUSE_VIEW, 1), 1, [500, 340])
    for (const turn of [-0.6, 0.4, 2]) for (const k of [1, 2, 5]) {
      const view = viewHolding(house, lane, { ...HOUSE_VIEW, turn }, 1, point, [500, 340], k)
      const [x, y] = pointUnder(house, viewCamera(house, lane, view, 1), 1, [500, 340])
      expect([x, y]).toEqual([expect.closeTo(point[0], 5), expect.closeTo(point[1], 5)])
    }
  })
  it('never goes nearer than it may, nor further away than the whole house, nor off the house', () => {
    const point = pointUnder(house, viewCamera(house, lane, HOUSE_VIEW, 1), 1, at)
    expect(viewHolding(house, lane, HOUSE_VIEW, 1, point, at, 99).k).toBe(NEAREST)
    expect(viewHolding(house, lane, HOUSE_VIEW, 1, point, at, 0.1).k).toBe(1)
    const { focus } = viewHolding(house, lane, HOUSE_VIEW, 1, point, [9000, 9000], 3)
    expect(Math.abs(focus![0] - house.pivot[0])).toBeLessThanOrEqual(house.w / 2)
    expect(Math.abs(focus![1] - house.pivot[1])).toBeLessThanOrEqual(house.h / 2)
  })
  it('the sharp pictures of a storey keep their own budget', () => {
    for (const shape of [0.3, 1, 2.5]) for (const n of [1, 2, 5]) {
      const side = pictureSide(n, shape, SHARP_PIXELS, SHARP_SIDE)
      expect(side * side * Math.min(shape, 1 / shape) * n).toBeLessThanOrEqual(SHARP_PIXELS)
    }
  })
})

describe('what stands in the house', () => {
  const standing = houseMarks(house, marks)
  it('a symbol over two storeys stands on both', () => {
    expect(standing.map((m) => m.id)).toEqual(['f:0', 'f:1', 's:0', 't:2'])
  })
  it('opens where a Trupp is, before where most symbols are', () => {
    expect(busiestStorey(house, standing)).toBe(2)
    expect(busiestStorey(house, standing.filter((m) => m.anno.kind === 'symbol'))).toBe(0)
    expect(busiestStorey(house, [])).toBe(0)
  })
  it('a Trupp that is out leaves no dot', () => {
    const svg = () => '<svg><path fill="#ffffff"/><path fill="#e5342b"/></svg>'
    const trupp = { id: 'a', status: 'aktiv' } as Trupp
    expect(storeyDots(standing, 2, [trupp], svg)).toHaveLength(1)
    expect(storeyDots(standing, 2, [{ ...trupp, status: 'raus' }], svg)).toEqual([])
    expect(storeyDots(standing, 1, [], svg)[0].color).toBe('#e5342b')
  })
})

describe('the ink', () => {
  it('a Leitung that climbs is drawn on both storeys and joined by one riser', () => {
    const { ink, risers } = houseInk(house, [{ id: 'l', kind: 'draw', floor: 0, pts: [[0.1, 0.5], [0.4, 0.5], [0.4, 0.5, 1], [0.6, 0.5, 1]], arrow: true }])
    expect(ink.map((i) => [i.floor, i.pts.length, !!i.arrow])).toEqual([[0, 2, false], [1, 2, true]])
    expect(risers).toMatchObject([{ from: { floor: 0 }, to: { floor: 1, at: onPlane(house, 0.4, 0.5) } }])
  })
  it('a hidden trail stays hidden', () => {
    const walked: BoardAnno = { ...marks[2], trail: [{ x: 0.1, y: 0.1, t: '12:00', floor: 1 }, { x: 0.2, y: 0.1, t: '12:01', floor: 1 }] }
    expect(houseInk(house, [walked]).ink).toMatchObject([{ floor: 1, dashed: true }])
    expect(houseInk(house, [walked], { hiddenTrails: new Set(['t']) }).ink).toEqual([])
  })
})

it('every recorded position stands on the storey it was recorded on, also a single one and a removed Trupp’s', () => {
  const walked: BoardAnno = { ...marks[2], floor: 1, trail: [{ x: 0.1, y: 0.1, t: '12:00', floor: 0 }, { x: 0.2, y: 0.1, t: '12:01' }] }
  const ghost = { id: 'g', sourceId: 'x', name: 'Trupp 3', createdAt: '', points: [{ x: 0.3, y: 0.3, t: '12:02', floor: 2 }, { x: 0.4, y: 0.3, t: '12:03', floor: 9 }] }
  const points = houseTrail(house, [walked], { ghosts: [ghost] })
  expect(points.map((p) => [p.floor, p.ghost?.id, p.last])).toEqual([[0, undefined, false], [1, undefined, true], [2, 'g', false]])
  expect(points[0].at).toEqual(onPlane(house, 0.1, 0.1))
  expect(houseTrail(house, [walked], { hiddenTrails: new Set([walked.id]) })).toEqual([])
})

it('the pictures of a house stay under one budget, however many storeys it has', () => {
  for (const shape of [0.3, 0.8, 1, 2.5]) for (let n = 2; n <= 20; n++) {
    const side = pictureSide(n, shape), short = side * Math.min(shape, 1 / shape)
    expect(side).toBeLessThanOrEqual(PICTURE_SIDE)
    expect(side * short * n).toBeLessThanOrEqual(PICTURE_PIXELS)
  }
})
