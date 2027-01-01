// @vitest-environment jsdom
// An earlier Einsatz in the device's own copy of the Gebäude card: kept for an editor or el without
// a network, left out for any other login on the same device. (The server's half: test_building_facts.)
import 'fake-indexeddb/auto'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), apiGet }))

import { ApiError } from './api'
import { buildingWhere } from './api/building'
import { idbSet } from './idb'
import { useBuildingInfo } from './useBuildingInfo'

afterEach(cleanup)

const inc = { id: 'inc-1', address: 'Hauptstrasse 10', lat: 47.5, lng: 7.5 }

it.each([
  ['an editor or el', true, 'obj-a', 'Brand Keller'],
  ['any other login', false, 'obj-a', undefined],
  ['another Objekt picked', true, 'obj-b', undefined],
])('offline, %s', async (_, may, picked, title) => {
  await idbSet('kp-front-building-inc-1', {
    registers: 'on', egid: '1', address: inc.address, gwr: null, gwr_status: 'none', plants: [], pv_status: 'skipped',
    registers_fetched_at: null, object: null, visit: null, where: buildingWhere(inc.address, inc.lat, inc.lng), picked: 'obj-a',
    earlier: { started_at: '2026-08-18T20:00:00Z', title: 'Brand Keller', address: inc.address, match: 'object', summary: null },
  })
  apiGet.mockRejectedValue(new ApiError(0, 'offline'))
  const { result } = renderHook(() => useBuildingInfo(inc, picked, true, may))
  await waitFor(() => expect(result.current).not.toBeNull())
  expect(result.current?.earlier?.title).toBe(title)
})
