import { describe, expect, it, vi } from 'vitest'
import { createSaveStatus, headWarning } from './saveStatus'

// The chip folds every outbox (docs/sync-and-offline.md · «saved» means every queue acknowledged).
describe('saveStatus', () => {
  it('says «synced» only when every part is, the worst part otherwise', () => {
    const save = createSaveStatus()
    expect(save.get().badge).toBe('synced')
    save.set({ journal: 'pending', media: 'offline' })
    expect(save.get()).toMatchObject({ records: 'pending', base: 'offline', badge: 'offline' })
    save.set({ journal: 'synced', media: 'synced', audit: 'storage' })
    expect(save.get().badge).toBe('storage')
  })

  it('stays amber while closed-refused entries are unexported, and only over «synced»', () => {
    const save = createSaveStatus({ closedRefusedUnexported: true })
    expect(save.get()).toMatchObject({ base: 'synced', badge: 'pending' })
    save.set({ workspace: 'error' })
    expect(save.get().badge).toBe('error')
  })

  it('names a refused Verlauf row or audit event as a delivery failure', () => {
    const save = createSaveStatus({ workspace: 'error' })
    expect(save.get().deliveryFailed).toBe(false)
    save.set({ audit: 'error' })
    expect(save.get().deliveryFailed).toBe(true)
  })

  it('leaves a refused workspace save to its toast, and says every other warning (headWarning)', () => {
    const word = (parts: Parameters<typeof createSaveStatus>[0], online = true) => headWarning(createSaveStatus(parts).get(), online)
    expect(word({})).toBe('')
    expect(word({}, false)).toBe('offline')
    expect(word({ workspace: 'offline' })).toBe('offline')
    expect(word({ workspace: 'pending' }, false)).toBeNull()
    expect(word({ workspace: 'error' })).toBe('') // the toast
    expect(word({ journal: 'error' })).toBe('error')
    expect(word({ workspace: 'error', journal: 'error' })).toBe('error') // «Einträge …», which the toast does not say
    expect(word({ workspace: 'storage' })).toBe('storage')
  })

  it('tells a listener only when a part changed; `watch` only when its value did', () => {
    const save = createSaveStatus()
    const any = vi.fn(), records = vi.fn()
    save.subscribe(any)
    save.watch((s) => s.records, records)
    save.set({ workspace: 'synced' })
    expect(any).not.toHaveBeenCalled()
    save.set({ media: 'pending' }) // a part, but not the records'
    expect(any).toHaveBeenCalledTimes(1)
    expect(records).not.toHaveBeenCalled()
    save.set({ journal: 'pending' })
    expect(records).toHaveBeenCalledWith('pending')
  })
})
