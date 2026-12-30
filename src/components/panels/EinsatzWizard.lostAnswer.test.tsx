// @vitest-environment jsdom
// One tap on «Eröffnen» makes one Einsatz, whatever happens to the answer. The real form, the real
// create queue (lib/api/localIncidents) and the real IndexedDB layer, against a server that keeps
// the backend's contract for a repeated id (backend/tests/test_incident_create_retry.py).
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { appConfig } from '../../config/appConfig'
import { flushCreates, heldCreates, localIncidentList, publishSeparately, setCreateOwner } from '../../lib/api/localIncidents'
import { clearAllDrafts, setDraftOwner } from '../../lib/draftKeep'
import { idbUpdate } from '../../lib/idb'
import { EinsatzWizard } from './EinsatzWizard'

vi.mock('../MapPicker', () => ({ MapPicker: () => null }))
vi.mock('../../lib/idb', async (orig) => {
  const real = await orig<typeof import('../../lib/idb')>()
  return { ...real, idbUpdate: vi.fn(real.idbUpdate) }
})

const ix = appConfig.copy.intake
const DRAFT = 'kp-draft-of:a:einsatz-wizard:new'
/** How an answer gets lost after the server saved the Einsatz. */
const LOST: Record<string, () => Response> = {
  'the network drops': () => { throw new TypeError('Failed to fetch') },
  'the request times out': () => { throw new DOMException('timed out', 'TimeoutError') },
  'a deploy answers 502': () => new Response('<html>Bad Gateway</html>', { status: 502 }),
}
const losses = Object.entries(LOST)

/** id → the body the server saved it with */
let saved: Map<string, string>
/** what becomes of the answers of the next creates, in order; none left = it arrives */
let answers: (() => Response | Promise<Response>)[]
const onCreated = vi.fn()
let editors = 0
let editor = ''

beforeEach(() => {
  setDraftOwner('a')
  saved = new Map()
  answers = []
  editor = `editor-${++editors}`
  setCreateOwner(editor)
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (path !== '/api/incidents' || init?.method !== 'POST') {
      const id = path.split('/')[3] ?? '', inc = saved.get(id)
      if (inc === undefined) return Response.json([])
      const now: unknown = { ...JSON.parse(inc), ...(init?.method === 'PATCH' && JSON.parse(String(init.body))) }
      saved.set(id, JSON.stringify(now))
      return Response.json(now)
    }
    const body = String(init.body), { id } = JSON.parse(body) as { id: string }
    const known = saved.get(id)
    if (known === undefined) saved.set(id, body)
    const lost = answers.shift()
    if (lost) return lost()
    return known === undefined || known === body ? Response.json(JSON.parse(body), { status: 201 })
      : Response.json({ detail: 'Einsatz-ID bereits vergeben.' }, { status: 409 })
  }))
})
afterEach(() => {
  cleanup()
  clearAllDrafts()
  setCreateOwner(null)
  onCreated.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const open = () => render(<EinsatzWizard onClose={() => {}} onCreated={onCreated} />)
const type = (title: string) => fireEvent.change(screen.getByPlaceholderText(ix.titlePlaceholder), { target: { value: title } })
const tap = async () => fireEvent.click(await screen.findByRole('button', { name: ix.open }))
const posts = () => vi.mocked(fetch).mock.calls.filter(([path, init]) => path === '/api/incidents' && init?.method === 'POST').length
/** The device could not keep the Einsatz either, so the form stays and the person taps again. */
const storageFull = () => vi.mocked(idbUpdate).mockResolvedValueOnce(false)
const opened = (times = 1) => waitFor(() => expect(onCreated).toHaveBeenCalledTimes(times))
/** the ids the form handed to the app */
const openedIds = () => new Set(onCreated.mock.calls.map(([inc]) => (inc as { id: string }).id))

it.each(losses)('%s: the Einsatz opens at once, and its sync makes no second one', async (_name, lose) => {
  answers = [lose, lose]
  open()
  type('Kellerbrand')
  await tap()
  await opened()
  await flushCreates() // this answer is lost as well
  expect(await localIncidentList()).toHaveLength(1)
  await flushCreates()
  expect(await localIncidentList()).toEqual([])
  expect(posts()).toBe(3)
  expect([...saved.keys()]).toEqual([...openedIds()])
})

it.each(losses)('%s, and a second tap on the same screen', async (_name, lose) => {
  answers = [lose]
  storageFull()
  open()
  type('Kellerbrand')
  await tap()
  await tap()
  await opened()
  expect(posts()).toBe(2)
  expect([...saved.keys()]).toEqual([...openedIds()])
})

it.each(losses)('%s, and a tap after the form was closed and opened again', async (_name, lose) => {
  answers = [lose]
  storageFull()
  const first = open()
  type('Kellerbrand')
  await tap()
  await screen.findByRole('button', { name: ix.open })
  first.unmount()
  open()
  await tap()
  await opened()
  expect(posts()).toBe(2)
  expect([...saved.keys()]).toEqual([...openedIds()])
})

it('the page restarts before the answer, and the person taps again', async () => {
  answers = [() => new Promise(() => {})]
  const first = open()
  type('Kellerbrand')
  await tap()
  await waitFor(() => expect(posts()).toBe(1))
  const draft = sessionStorage.getItem(DRAFT)
  first.unmount()
  clearAllDrafts()
  setCreateOwner(null)
  sessionStorage.setItem(DRAFT, draft ?? '')
  setCreateOwner(editor)
  open()
  await tap()
  await opened()
  expect(posts()).toBe(2)
  expect([...saved.keys()]).toEqual([...openedIds()])
})

it.each([
  ['the same form', 'Kellerbrand', false],
  ['a corrected form', 'Zimmerbrand', false],
  ['a corrected form, whose answer is lost first', 'Zimmerbrand', true],
])('a second tap while the first request still runs, and both answers are lost: one Einsatz on the device and the server – %s', async (_name, title, lastFirst) => {
  const cut: (() => void)[] = []
  const hang = () => new Promise<Response>((_, reject) => { cut.push(() => reject(new TypeError('Failed to fetch'))) })
  answers = [hang, hang]
  const first = open()
  type('Kellerbrand')
  await tap()
  await waitFor(() => expect(cut).toHaveLength(1))
  first.unmount()
  open()
  type(title)
  await tap()
  await waitFor(() => expect(cut).toHaveLength(2))
  if (lastFirst) cut.reverse()
  for (const lose of cut) lose()
  await opened(2)
  expect(openedIds().size).toBe(1)
  expect((await localIncidentList()).map((i) => i.title)).toEqual([title])
  await flushCreates()
  expect(await localIncidentList()).toEqual([])
  expect([...saved.keys()]).toEqual([...openedIds()])
  expect([...saved.values()].map((body) => (JSON.parse(body) as { title: string }).title)).toEqual([title])
})

it.each([
  ['the answer arrives', false, false],
  ['the answer is a possible duplicate', true, false],
  ['the answer is a possible duplicate, before the correction is stored', true, true],
])('a correction stored while the queue sends the first attempt is not lost: %s', async (_name, held, heldFirst) => {
  const cut: (() => void)[] = []
  const hang = () => new Promise<Response>((_, reject) => { cut.push(() => reject(new TypeError('Failed to fetch'))) })
  let answer!: (r: Response) => void
  answers = [hang, hang, () => new Promise<Response>((resolve) => { answer = resolve })]
  const first = open()
  type('Kellerbrand')
  await tap()
  await waitFor(() => expect(cut).toHaveLength(1))
  first.unmount()
  open()
  type('Zimmerbrand')
  await tap()
  await waitFor(() => expect(cut).toHaveLength(2))
  cut[0]()
  await opened()
  const sync = flushCreates()
  await waitFor(() => expect(posts()).toBe(3))
  const reply = async () => {
    answer(held
      ? Response.json({ detail: { code: 'possible_duplicate', message: 'x', matches: [{ id: 'm1', title: 'Brand', started_at: '2026-12-29T01:00:00Z' }] } }, { status: 409 })
      : Response.json({}, { status: 201 }))
    await sync
  }
  if (heldFirst) await reply()
  cut[1]()
  await opened(2)
  if (!heldFirst) await reply()
  expect(heldCreates()).toHaveLength(held ? 1 : 0)
  expect((await localIncidentList()).map((i) => i.title)).toEqual(['Zimmerbrand'])
  if (held) await publishSeparately([...openedIds()][0])
  else await flushCreates()
  expect(await localIncidentList()).toEqual([])
  expect([...saved.values()].map((body) => (JSON.parse(body) as { title: string }).title)).toEqual(['Zimmerbrand'])
})

it('an Einsatz opened offline is made once, also when the answer to its sync is lost', async () => {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  answers = [LOST['the network drops']]
  open()
  type('Kellerbrand')
  await tap()
  await opened()
  expect(posts()).toBe(0)
  link.mockReturnValue(true)
  await flushCreates()
  await flushCreates()
  expect(posts()).toBe(2)
  expect(await localIncidentList()).toEqual([])
  expect([...saved.keys()]).toEqual([...openedIds()])
})

it('two Einsätze with the same words, made on purpose, stay two', async () => {
  for (const n of [1, 2]) {
    const form = open()
    type('Kellerbrand')
    await tap()
    await opened(n)
    form.unmount()
  }
  expect(saved.size).toBe(2)
  expect(openedIds().size).toBe(2)
})

it('«Abbrechen» after a lost answer: the next form is another Einsatz', async () => {
  answers = [LOST['the network drops']]
  storageFull()
  const first = open()
  type('Kellerbrand')
  await tap()
  await screen.findByRole('button', { name: ix.open })
  fireEvent.click(screen.getByRole('button', { name: ix.cancel }))
  first.unmount()
  open()
  type('Ölspur')
  await tap()
  await opened()
  expect([...saved.values()].map((body) => (JSON.parse(body) as { title: string }).title)).toEqual(['Kellerbrand', 'Ölspur'])
})
