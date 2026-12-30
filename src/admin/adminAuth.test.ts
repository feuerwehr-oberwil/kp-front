import { beforeEach, expect, it, vi } from 'vitest'

const { apiPost, order } = vi.hoisted(() => ({ apiPost: vi.fn(), order: [] as string[] }))
vi.mock('../lib/api', async () => ({ ...await vi.importActual<typeof import('../lib/api')>('../lib/api'), apiPost }))

import { AUTH_LOCK } from '../lib/authLock'
import { adminLogin } from './adminAuth'

beforeEach(() => { order.length = 0; apiPost.mockReset() })

it('the unlock holds the cookie lock until it is answered, so an «Abmelden» cannot fall in between', async () => {
  vi.stubGlobal('navigator', { locks: { request: async (name: string, run: () => Promise<unknown>) => {
    order.push(`lock ${name}`)
    try { return await run() } finally { order.push('free') }
  } } })
  apiPost.mockImplementation(async (path: string) => { await Promise.resolve(); order.push(path); return { ok: true } })
  await adminLogin('geheim')
  expect(order).toEqual([`lock ${AUTH_LOCK}`, '/api/admin/login', 'free'])
  vi.unstubAllGlobals()
})
