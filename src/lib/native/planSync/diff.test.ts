// The delete floor counts retired plans; a moved plan's old path is never held back by it.
import { expect, it } from 'vitest'
import { diff, displaced, pathKey, type Plan } from './diff'

const plans: Plan[] = Array.from({ length: 10 }, (_, i) => ({
  dataset_id: String(i), path: 'House/' + i + '.pdf', version: 1, size_bytes: 5,
  url: '/api/reference/' + i, sha256: null,
}))

it('allows three removals on a small index and counts indexed datasets once', () => {
  expect(diff(plans, plans.slice(3)).deletes).toEqual(plans.slice(0, 3))
  const moved = plans.slice(0, 4).map(p => ({ ...p, path: 'Old/' + p.path }))
  expect(diff([...plans, ...moved], plans)).toMatchObject({ floor: false, deletes: moved })
})

it('holds back retirements past the allowance but still clears moved paths', () => {
  const moved = { ...plans[9], path: 'Old/9.pdf' }
  expect(diff([...plans, moved], plans.slice(4))).toMatchObject({ floor: true, deletes: [moved] })
})

it('downloads moved and revised datasets, leaving a reused path in place', () => {
  const changed = [{ ...plans[0], path: 'New/A.pdf' }, { ...plans[1], version: 2 },
    { ...plans[2], dataset_id: 'other' }]
  expect(diff(plans, [...changed, ...plans.slice(3)])).toEqual({
    floor: false, downloads: changed, unchanged: plans.slice(3), deletes: [plans[0]],
  })
})

it('folds canonical and case variants but keeps dotless i distinct', () => {
  expect(pathKey('Halle I')).toBe(pathKey('Halle i'))
  expect(pathKey('Halle I')).not.toBe(pathKey('Halle ı'))
  expect(pathKey('Hällé')).toBe(pathKey('HÄLLÉ'.normalize('NFD')))
})

it('finds the displaced copy of an empty place, never somebody’s own (alt) file or an indexed (alt) plan', () => {
  const plan = plans[0]
  const backup = plan.path.replace('.pdf', ' (alt).pdf')
  expect(displaced([plan], [backup], [backup])).toEqual([{ path: plan.path, backup }])
  expect(displaced([plan], [backup, plan.path], [backup])).toEqual([])
  expect(displaced([plan], [backup], [])).toEqual([])
  expect(displaced([plan, { ...plans[1], path: backup }], [backup], [backup])).toEqual([])
})
