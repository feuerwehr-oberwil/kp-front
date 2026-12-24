// @vitest-environment jsdom
// «Station wechseln» ends the phone's push token in the same request that ends the session.
import { expect, it, vi } from 'vitest'
import { changeStation } from './changeStation'

const io = vi.hoisted(() => ({ leave: vi.fn(async () => undefined), token: vi.fn(async (): Promise<string | undefined> => 'token-1') }))
vi.mock('./station', () => ({ leaveStation: io.leave }))
vi.mock('../lib/push', () => ({ forgetPushRegistration: io.token }))
vi.mock('../lib/unsentAccounts', () => ({ unsentAccounts: async () => [] }))
vi.mock('../lib/ui', () => ({ confirmDialog: async () => true, toast: vi.fn() }))

it('tells the station the token before it leaves, and leaves without one too', async () => {
  const sent = vi.fn(async (_url: string, _init: RequestInit) => new Response())
  vi.stubGlobal('fetch', sent)
  await changeStation()
  expect(sent).toHaveBeenCalledExactlyOnceWith('/api/auth/logout', expect.objectContaining({ method: 'POST', body: '{"token":"token-1"}' }))
  expect(io.token.mock.invocationCallOrder[0]).toBeLessThan(sent.mock.invocationCallOrder[0])
  expect(io.leave).toHaveBeenCalledOnce()
  io.token.mockResolvedValueOnce(undefined)
  await changeStation()
  expect(sent.mock.calls[1][1].body).toBeUndefined()
  expect(io.leave).toHaveBeenCalledTimes(2)
  vi.unstubAllGlobals()
})
