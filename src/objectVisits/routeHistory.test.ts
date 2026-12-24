// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appHistoryDepth, isWalkPop, leaveAppEntries, navigateTo, pushAppEntry, walkBack, whenSettled } from './route'

// iOS offers its edge-swipe back exactly when there is an entry to go back to (route · the ⚠️
// above `appHistoryDepth`). Leaving the Objektbesuche must therefore leave NOTHING behind the
// screen it returns to — not a replaced «/» entry per visit, as it did until 05.10.2026.
const popped = () => new Promise<void>((r) => window.addEventListener('popstate', () => r(), { once: true }))

// A walk back leaves the walked-over entries FORWARD, and a push over a forward entry does not
// make the history longer. So each test starts on a plain entry of its own at the end of the
// history: a test that counts entries from its floor counts the same in any test order.
afterEach(() => window.history.pushState(null, ''))

describe('the app counts its own history entries', () => {
  it('walks back over every push when leaving, landing on the entry it was entered from', async () => {
    window.history.replaceState(null, '', '/')
    const floor = window.history.length
    expect(appHistoryDepth()).toBe(0)
    navigateTo('/besuche')
    navigateTo('/besuche?liste=fu')
    navigateTo('/besuche/v1', { replace: true }) // a replace keeps the depth
    pushAppEntry('/besuche/v1', { reader: true }) // the plan reader's entry is counted too
    expect(appHistoryDepth()).toBe(3)
    const done = popped()
    leaveAppEntries('/')
    await done
    expect(window.location.pathname).toBe('/')
    expect(appHistoryDepth()).toBe(0)
    // the entries are FORWARD now, not behind: nothing for a back swipe to reach
    expect(window.history.length).toBe(floor + 3)
  })

  it('with nothing pushed (a deep link at start) it replaces in place', () => {
    window.history.replaceState(null, '', '/besuche/v9')
    const len = window.history.length
    leaveAppEntries('/')
    expect(window.location.pathname).toBe('/')
    expect(window.history.length).toBe(len)
  })

  it('an entry from another page load (before a reload) is not counted', () => {
    window.history.replaceState({ kpDoc: 'earlier-load', kpDepth: 4 }, '', '/besuche')
    expect(appHistoryDepth()).toBe(0)
  })
})

// sweep 28.10.2026 #11 — iOS's swipe from the right edge is a forward traversal, offered exactly
// when a walk left entries forward (the Checkliste's levels after leaving them)
describe('never a step forward', () => {
  it('walks a forward traversal straight back, and no surface hears it as the user\'s', async () => {
    window.history.replaceState(null, '', '/')
    pushAppEntry('/')
    pushAppEntry('/')
    const heard: boolean[] = []
    const surface = (e: Event) => heard.push(isWalkPop(e))
    window.addEventListener('popstate', surface)
    const back = popped()
    walkBack(2)
    await back
    expect(appHistoryDepth()).toBe(0)
    heard.length = 0
    window.history.forward()
    // the forward pop never reached the surface; the walk back did, as a walk
    await vi.waitFor(() => expect(heard).toEqual([true]))
    expect(appHistoryDepth()).toBe(0)
    window.removeEventListener('popstate', surface)
  })

  it('keeps the native back: a step down is the user\'s, as before', async () => {
    window.history.replaceState(null, '', '/')
    pushAppEntry('/')
    const heard: boolean[] = []
    const surface = (e: Event) => heard.push(isWalkPop(e))
    window.addEventListener('popstate', surface)
    const back = popped()
    window.history.back()
    await back
    expect(appHistoryDepth()).toBe(0)
    expect(heard).toEqual([false])
    window.removeEventListener('popstate', surface)
  })
})

// A leave reads how deep the app stands and walks that far back. The walk lands a moment later,
// so a leave asked for meanwhile waits for it and reads the depth AFTER it (route · whenSettled):
// a second walk by the old depth would go below the app's floor.
describe('two leaves in a row', () => {
  it('the second leave, asked for before the first walk has landed, walks no further', async () => {
    window.history.replaceState(null, '', '/')
    navigateTo('/besuche')
    navigateTo('/besuche/v1')
    const go = vi.spyOn(window.history, 'go')
    const then = vi.fn()
    try {
      leaveAppEntries('/', then)
      leaveAppEntries('/', then)
      await vi.waitFor(() => expect(then).toHaveBeenCalledTimes(2))
      expect(go.mock.calls).toEqual([[-2]])
      expect(window.location.pathname).toBe('/')
      expect(appHistoryDepth()).toBe(0)
    } finally {
      go.mockRestore()
    }
  })

  it('two leaves behind a walk that is still under way walk one time, by the depth it landed on', async () => {
    window.history.replaceState(null, '', '/')
    navigateTo('/besuche')
    navigateTo('/besuche/v1')
    const go = vi.spyOn(window.history, 'go')
    const then = vi.fn()
    try {
      walkBack(1) // e.g. a closed layer takes its entry away
      leaveAppEntries('/', then)
      leaveAppEntries('/', then)
      await vi.waitFor(() => expect(then).toHaveBeenCalledTimes(2))
      // the walk that was under way, then the first leave over the one entry that is left
      expect(go.mock.calls).toEqual([[-1], [-1]])
      expect(window.location.pathname).toBe('/')
      expect(appHistoryDepth()).toBe(0)
    } finally {
      go.mockRestore()
    }
  })

  // the rule behind it, for everyone who waits (a leave, a trail's clean-up, a layer's entry)
  it('who waits behind a callback that walks runs when that walk has landed', async () => {
    window.history.replaceState(null, '', '/')
    navigateTo('/besuche')
    navigateTo('/besuche/v1')
    const depths: number[] = []
    walkBack(1)
    whenSettled(() => walkBack(1))
    whenSettled(() => depths.push(appHistoryDepth()))
    await vi.waitFor(() => expect(depths).toHaveLength(1))
    expect(depths).toEqual([0])
  })
})
