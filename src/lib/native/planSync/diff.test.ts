// The delete floor applies to the whole set, including renamed paths.
import { expect, it } from 'vitest'
import { diff, type Plan } from './diff'

const plans: Plan[] = Array.from({ length: 10 }, (_, i) => ({
  dataset_id: String(i), path: 'House/' + i + '.pdf', version: 1, size_bytes: 5,
  url: '/api/reference/' + i, sha256: null,
}))

it('keeps every old path when empty or below 90%, and accepts exactly 90%', () => {
  for (const count of [0, 8]) expect(diff(plans, plans.slice(0, count))).toMatchObject({ floor: true, deletes: [] })
  expect(diff(plans, plans.slice(0, 9))).toMatchObject({ floor: false, deletes: plans.slice(9) })
  expect(diff([], [])).toMatchObject({ floor: true })
})

it('downloads moved and revised datasets, leaving a reused path in place', () => {
  const changed = [{ ...plans[0], path: 'New/A.pdf' }, { ...plans[1], version: 2 },
    { ...plans[2], dataset_id: 'other' }]
  expect(diff(plans, [...changed, ...plans.slice(3)])).toEqual({
    floor: false, downloads: changed, unchanged: plans.slice(3), deletes: [plans[0]],
  })
})
