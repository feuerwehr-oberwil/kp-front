import { expect, it, vi } from 'vitest'
import { putWorkspace, savedBy } from './workspace'

const apiPut = vi.hoisted(() => vi.fn(async (_path: string, _body: unknown) => ({ workspace: null, workspace_rev: 2 })))
vi.mock('../api', async (real) => ({ ...(await real<typeof import('../api')>()), apiPut }))
vi.mock('../deviceName', () => ({ deviceName: () => 'Tablet KP' }))

it('names the one other device, and never guesses', () => {
  expect(savedBy(['Telefon EL'])).toBe('Telefon EL')
  expect(savedBy(['Tablet KP', 'Telefon EL'])).toBeUndefined() // two devices may share a name
  expect(savedBy(['Telefon EL', 'Telefon AS'])).toBeUndefined()
  expect(savedBy(['Tablet KP'])).toBeUndefined()
  expect(savedBy(undefined)).toBeUndefined()
})

it('the name rides on the save, and never in the workspace', async () => {
  await putWorkspace('e1', { entities: [] }, 1)
  expect(apiPut.mock.lastCall?.[1]).toMatchObject({ device: 'Tablet KP', workspace: { entities: [] } })
  expect(JSON.stringify((apiPut.mock.lastCall?.[1] as { workspace: unknown }).workspace)).not.toContain('Tablet')
})
