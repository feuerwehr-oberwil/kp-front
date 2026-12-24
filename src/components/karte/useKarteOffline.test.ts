import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ on: true, held: new Set<string>(['plan:a:modul5']) as Set<string> | null }))
vi.mock('../../lib/nativePlatform', () => ({ isNativeApp: () => native.on }))
vi.mock('../../lib/native/planSync', () => ({ heldDatasets: async () => native.held }))
vi.mock('../../lib/karte/availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/karte/availability')>()),
  openPlanProbe: async () => async () => false,
  openPlanTilesProbe: async () => null,
}))

import { heldPlanPages } from './useKarteOffline'

const plans = [{ id: 'plan:a:modul5', version: 2 }, { id: 'plan:b:modul6', version: 1 }] as Parameters<typeof heldPlanPages>[0]

describe('heldPlanPages', () => {
  beforeEach(() => { native.on = true; native.held = new Set(['plan:a:modul5']) })

  it('counts a plan the native plan folder holds, though the browser cache does not', async () => {
    const held = await heldPlanPages(plans)
    expect(held['plan:a:modul5@2']?.pdf).toBe(true)
    expect(held['plan:b:modul6@1']?.pdf).toBe(false)
  })

  it('ignores the folder in a browser', async () => {
    native.on = false
    expect((await heldPlanPages(plans))['plan:a:modul5@2']?.pdf).toBe(false)
  })
})
