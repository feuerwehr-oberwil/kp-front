import { afterEach, describe, expect, it, vi } from 'vitest'

const read = async (mark: string) => {
  vi.resetModules()
  vi.stubGlobal('document', { querySelector: () => ({ content: mark }) })
  return import('./buildInfo')
}
afterEach(() => vi.unstubAllGlobals())

describe('the build names itself', () => {
  it('in the browser by the release and the commit', async () => {
    const m = await read('922dba9@2026-06-22T10:00:00Z')
    expect(m.STORE_VERSION).toBe('')
    expect(m.LOGGED_BUILD).toBe(`v${m.APP_VERSION}+922dba9`)
    expect(m.buildLabel()).toBe(`v${m.APP_VERSION} · 922dba9 · 22.06.2026`)
  })
  it('in a phone app by the store version', async () => {
    const m = await read('922dba9@2026-06-22T10:00:00Z@ios-1.0.1+7')
    expect(m.LOGGED_BUILD).toBe('ios-1.0.1+7+922dba9')
    expect(m.buildLabel()).toBe('1.0.1 (7) · 922dba9 · 22.06.2026')
  })
})
