// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const worker = new EventTarget()
/** the module reads the start address once, so each case loads it anew */
async function boot(address: string) {
  window.history.replaceState(null, '', address)
  vi.resetModules()
  return { ...await import('./notifyTarget'), ...await import('./useNotifiedEinsatz') }
}
beforeEach(() => { Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker }) })
afterEach(() => { cleanup(); Reflect.deleteProperty(navigator, 'serviceWorker') })

describe('a tapped alarm that names its Einsatz', () => {
  it('waits for the start, and no open Einsatz takes it before', async () => {
    const app = await boot('/?kpn=atemschutz%3At1&einsatz=inc-1')
    const open = vi.fn()
    const { rerender } = renderHook(({ ready }) => app.useNotifiedEinsatz(ready, open), { initialProps: { ready: false } })
    expect(app.claimBootNotifyTarget(['atemschutz'])).toBeNull()
    expect(open).not.toHaveBeenCalled()
    rerender({ ready: true })
    expect(open).toHaveBeenCalledExactlyOnceWith('inc-1', 'atemschutz:t1')
    expect(window.location.search).toBe('')
  })

  it('reaches the running app, and leaves a tap without an Einsatz to the open one', async () => {
    const app = await boot('/')
    app.keepTappedNotifications()
    const open = vi.fn()
    renderHook(() => app.useNotifiedEinsatz(true, open))
    const tap = (data: object) => act(() => { worker.dispatchEvent(new MessageEvent('message', { data: { type: 'kp-notification-click', ...data } })) })
    tap({ target: 'journal' })
    expect(open).not.toHaveBeenCalled()
    tap({ target: 'journal', incidentId: 'inc-2' })
    expect(open).toHaveBeenCalledExactlyOnceWith('inc-2', 'journal')
  })

  it('outlives the PIN pad: a tap before the login opens its Einsatz after it', async () => {
    const app = await boot('/')
    app.keepTappedNotifications()
    worker.dispatchEvent(new MessageEvent('message', { data: { type: 'kp-notification-click', target: 'journal', incidentId: 'inc-3' } }))
    const open = vi.fn()
    renderHook(() => app.useNotifiedEinsatz(true, open))
    expect(open).toHaveBeenCalledExactlyOnceWith('inc-3', 'journal')
  })

  it('goes to the workspace of its own Einsatz only', async () => {
    const app = await boot('/')
    app.handOverNotifyTarget('atemschutz:t1', 'inc-1')
    expect(app.claimBootNotifyTarget(['atemschutz'], 'inc-2')).toBeNull()
    expect(app.claimBootNotifyTarget(['atemschutz'], 'inc-1')).toBe('atemschutz:t1')
  })
})

describe('the icon shortcuts', () => {
  it('«Neuer Einsatz» asks for the form once the start is over', async () => {
    const app = await boot('/?kpn=neu')
    const create = vi.fn()
    const { rerender } = renderHook(({ ready }) => app.useStartShortcuts(ready, { create, log: vi.fn() }), { initialProps: { ready: false } })
    expect(create).not.toHaveBeenCalled()
    rerender({ ready: true })
    expect(create).toHaveBeenCalledOnce()
  })

  it('works in the running app too, and once for the launch that started it', async () => {
    let launch: (l: { targetURL: string }) => void = () => {}
    vi.stubGlobal('launchQueue', { setConsumer: (c: typeof launch) => { launch = c } })
    const app = await boot('/?kpn=neu')
    app.keepLaunchedShortcuts()
    const create = vi.fn()
    renderHook(() => app.useStartShortcuts(true, { create, log: vi.fn() }))
    const url = new URL('/?kpn=neu', window.location.href).href
    launch({ targetURL: url })
    expect(create).toHaveBeenCalledOnce()
    launch({ targetURL: url })
    expect(create).toHaveBeenCalledTimes(2)
    vi.unstubAllGlobals()
  })

  it('«Verlauf» is asked for once and leaves nothing behind', async () => {
    const app = await boot('/?kpn=journal')
    const log = vi.fn()
    renderHook(() => app.useStartShortcuts(true, { create: vi.fn(), log }))
    expect(log).toHaveBeenCalledOnce()
    expect(app.claimBootNotifyTarget(['journal'])).toBeNull()
  })
})
