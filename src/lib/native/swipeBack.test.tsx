// @vitest-environment jsdom
// What the iPhone app's swipe hears about the step under it, and which pictures it is asked to take.
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Sent = { key: string; area: number[]; from?: string; none?: true }
let sent: Sent[]
let hasStep: boolean | undefined
let app: Awaited<ReturnType<typeof load>>

// the bridge must be there when the modules load, as in the app
async function load() {
  vi.resetModules()
  vi.stubGlobal('webkit', { messageHandlers: { kpSwipe: { postMessage: (m: Sent | { back: boolean }) => { if ('back' in m) hasStep = m.back; else sent.push(m) } } } })
  const [swipe, layer, route] = [await import('./swipeBack'), await import('../overlays/layer'), await import('../../objectVisits/route')]
  return { ...swipe, ...layer, ...route }
}

const keys = () => sent.map((m) => (m.none ? `${m.key}-` : m.from ? `${m.key}<${m.from}` : m.key))
/** A menu whose choice is over: long enough ago to be no hand-over any more. */
const later = () => vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5000)

beforeEach(async () => {
  sent = []
  window.history.replaceState(null, '', '/')
  document.elementFromPoint = () => null
  app = await load()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren() })

it('the operational screen has no step; a page has one, back to the picture taken when it was left', () => {
  expect(app.askSwipe()).toBeNull()
  expect(hasStep).toBe(false)
  app.pushAppEntry('/besuche')
  expect(hasStep).toBe(true)
  app.pushAppEntry('/besuche/1')
  expect(keys()).toEqual(['d0', 'd1'])
  expect(app.askSwipe()).toMatchObject({ flat: false, key: 'd1' })
})

it('a sheet closes without a slide and takes no picture of its own', async () => {
  const sheet = renderHook(() => app.useBackLayer(true, () => {}))
  await waitFor(() => expect(app.appHistoryDepth()).toBe(1))
  expect(app.askSwipe()).toEqual({ depth: 1, flat: true })
  expect(keys()).toEqual(['clean'])
  sheet.unmount()
})

it('a page opened from a menu goes back to the page without the menu, and leaves no dead step', async () => {
  const menu = renderHook(({ open }) => app.useBackLayer(open, () => {}), { initialProps: { open: true } })
  await waitFor(() => expect(app.appHistoryDepth()).toBe(1))
  menu.rerender({ open: false })
  app.pushAppEntry('/besuche')
  // the menu's picture is of the page before it: a visit opened at once has its own
  app.pushAppEntry('/besuche/1')
  expect(keys()).toEqual(['clean', 'd1<clean', 'd2'])
  await new Promise((r) => setTimeout(r, 5))
  await act(() => app.stepBack(app.appHistoryDepth()))
  await act(() => app.stepBack(app.appHistoryDepth()))
  await waitFor(() => expect(app.appHistoryDepth()).toBe(0))
  expect(app.askSwipe()).toBeNull()
  expect(hasStep).toBe(false)
  const back = vi.spyOn(window.history, 'back')
  await app.stepBack(1)
  expect(back).not.toHaveBeenCalled()
})

it('a sheet opened by a new tap right after another one closed has its own picture', async () => {
  const layer = () => app.useBackLayer(true, () => {})
  const first = renderHook(layer)
  first.unmount()
  const handOver = renderHook(layer) // closes and opens in one go: still the page under the first
  handOver.unmount()
  expect(keys()).toEqual(['clean'])
  window.dispatchEvent(new Event('pointerdown'))
  renderHook(layer).unmount()
  expect(keys()).toEqual(['clean', 'clean'])
})

it('a level that was stepped over has no picture, one that was walked back to keeps its own', async () => {
  const { useHistoryTrail } = await import('../historyTrail')
  const trail = renderHook(() => useHistoryTrail('list', (a, b) => a === b))
  act(() => trail.result.current.go(['list', 'device', 'chapter']))
  await waitFor(() => expect(keys()).toEqual(['d0', 'd1-']))
  act(() => trail.result.current.go(['list', 'device']))
  await waitFor(() => expect(app.appHistoryDepth()).toBe(1))
  act(() => trail.result.current.go(['list', 'other', 'chapter']))
  await waitFor(() => expect(app.appHistoryDepth()).toBe(2))
  expect(keys()).toEqual(['d0', 'd1-', 'd1-'])
  trail.unmount()
})

it('a page over the app slides off the screen it covered', async () => {
  const page = () => { app.useCoveringPage(true); app.useBackLayer(true, () => {}, { page: true }) }
  const alone = renderHook(page)
  await waitFor(() => expect(app.askSwipe()).toMatchObject({ flat: false, key: 'clean' }))
  alone.unmount()
  await waitFor(() => expect(app.appHistoryDepth()).toBe(0))
  later()
  // a sheet stays open under it: that sheet belongs into the picture
  const sheet = renderHook(() => app.useBackLayer(true, () => {}))
  const over = renderHook(page)
  await waitFor(() => expect(app.askSwipe()).toMatchObject({ flat: false, key: 'cover' }))
  over.unmount()
  sheet.unmount()
})

it('the content is the screen without the bars that can be seen', async () => {
  const { contentArea } = await import('../swipePicture')
  const bar = (name: string, x: number, y: number, w: number, h: number) => {
    const el = document.createElement('div')
    el.className = name
    el.getBoundingClientRect = () => new DOMRect(x, y, w, h)
    document.body.append(el)
    return el
  }
  vi.stubGlobal('innerWidth', 390); vi.stubGlobal('innerHeight', 800)
  const seen = [bar('topbar', 8, 50, 374, 50), bar('navrail', 8, 720, 374, 60)]
  bar('topbar', 0, 0, 390, 300) // of the Einsatz under this page
  document.elementFromPoint = (_x, y) => (y < 100 ? seen[0] : y > 700 ? seen[1] : null)
  expect(contentArea()).toEqual([0, 100, 390, 620])
  // a message with a long text
  const message = bar('ml', 8, 108, 374, 400)
  document.elementFromPoint = () => message
  expect(contentArea()).toEqual([0, 508, 390, 292])
  // on a tablet the rail stands at the left
  document.body.replaceChildren()
  vi.stubGlobal('innerWidth', 1200)
  const rail = bar('navrail', 8, 80, 70, 640)
  document.elementFromPoint = () => rail
  expect(contentArea()).toEqual([78, 0, 1122, 800])
})
