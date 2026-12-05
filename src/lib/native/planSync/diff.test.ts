// The delete floor applies to the whole set, including renamed paths.
import { expect, it } from 'vitest'
import { backups, diff, pathKey, recovery, type Plan } from './diff'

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

it('folds canonical and case variants but keeps dotless i distinct', () => {
  expect(pathKey('Halle I')).toBe(pathKey('Halle i'))
  expect(pathKey('Halle I')).not.toBe(pathKey('Halle ı'))
  expect(pathKey('Hällé')).toBe(pathKey('HÄLLÉ'.normalize('NFD')))
})

it('counts unindexed PDFs towards the delete floor', () => {
  expect(diff(plans.slice(0, 3), plans.slice(0, 8), 10)).toMatchObject({ floor: true, deletes: [] })
})

it('recognises both crash points and leaves a separately indexed (alt) plan alone', () => {
  const plan = plans[0]
  const backup = plan.path.replace('.pdf', ' (alt).pdf')
  expect(backups([plan], [backup])).toMatchObject([{ path: plan.path, backup, missing: true }])
  expect(backups([plan], [backup, plan.path])).toMatchObject([{ missing: false }])
  expect(backups([plan, { ...plans[1], path: backup }], [backup])).toEqual([])
})

it('only clears a backup before the manifest when the main PDF is verified', () => {
  expect(recovery('old', 'old', null)).toBe('restore')
  expect(recovery('old', 'old', 'old')).toBe('remove-backup')
  expect(recovery('old', 'old', 'new')).toBe('verify-main')
  expect(recovery('old', 'unrelated', 'old')).toBe('unowned')
})
