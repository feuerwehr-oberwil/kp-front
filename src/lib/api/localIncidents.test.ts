// @vitest-environment jsdom
// Offline creates must precede every dependent write and survive a refusal or account switch.
import { afterEach, expect, it, vi } from 'vitest'
import { apiPost } from '../api'
import { idbSet } from '../idb'
import { createOrKeep, createStatus, flushCreates, heldCreates, localIncidentList, publishSeparately, setCreateOwner, subscribeCreates } from './localIncidents'
import { noteAnswered, isOnline } from '../connectivity'
import { editorPrintTransport, enqueuePrint } from '../printRelay'
import { listIncidentsShared } from './incidents'
import { setWorkspaceCacheOwner, WorkspaceSync } from './workspaceSync'

/** The server's hold: running Einsätze that may be the same event (backend app/incident_duplicates). */
const held = (...ids: string[]) => Response.json(
  { detail: { code: 'possible_duplicate', message: 'Möglicherweise derselbe Einsatz', matches: ids.map(id => ({ id, title: 'Brand Dachstock', started_at: '2026-12-21T13:03:00Z', source: 'divera' })) } },
  { status: 409 },
)
/** An Einsatz opened without a link, with the link back and `fetch` answering as the test says. */
async function offlineEinsatz(owner: string) {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const fetch = vi.fn((_path: string, _init?: RequestInit) => Promise.resolve(Response.json({})))
  vi.stubGlobal('fetch', fetch)
  setCreateOwner(owner)
  const inc = await createOrKeep({ title: 'Brand Dachstock', address: 'Teststrasse 2' })
  link.mockReturnValue(true)
  const sent = () => fetch.mock.calls.map(([path, init]) => [path, new Headers(init?.headers).get('X-Create-Reviewed')])
  return { inc, fetch, sent, journal: `/api/incidents/${inc.id}/journal` }
}

afterEach(() => {
  setCreateOwner(null)
  setWorkspaceCacheOwner(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('keeps the offline indicator while the browser still reports no link', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  window.dispatchEvent(new Event('offline'))
  noteAnswered()
  expect(isOnline()).toBe(false)
  window.dispatchEvent(new Event('online'))
})

it('restores an offline exercise for its owner and publishes it once before journal writes', async () => {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const fetch = vi.fn((_path: string) => Promise.resolve(Response.json({})))
  vi.stubGlobal('fetch', fetch)
  setCreateOwner('operator')
  const inc = await createOrKeep({ title: 'Probe', is_exercise: true })
  const journal = `/api/incidents/${inc.id}/journal`
  expect(createStatus(inc.id)).toBeTruthy()
  await expect(apiPost(journal, {})).rejects.toMatchObject({ status: 0 })
  expect(fetch).not.toHaveBeenCalled()
  setCreateOwner('other')
  expect(await localIncidentList()).toEqual([])
  setCreateOwner('operator')
  expect(await localIncidentList()).toEqual([inc])
  link.mockReturnValue(true)
  fetch.mockResolvedValueOnce(Response.json({ detail: 'Collision' }, { status: 409 }))
  await flushCreates()
  expect(createStatus(inc.id)).toBe('Collision')
  await Promise.all([apiPost(journal, {}), flushCreates(), flushCreates()])
  expect(fetch.mock.calls.map(args => args[0])).toEqual(['/api/incidents', '/api/incidents', journal])
  expect(createStatus(inc.id)).toBeNull()
})

it('holds an offline Einsatz for a possible duplicate until the operator consents to exactly the matches shown', async () => {
  const { inc, fetch, sent, journal } = await offlineEinsatz('held-operator')
  fetch.mockResolvedValueOnce(held('m1'))
  await flushCreates()
  expect(sent()).toEqual([['/api/incidents', null]])
  expect(new Headers(fetch.mock.calls[0][1]?.headers).get('X-Create-Offline')).toBe('1')
  expect(heldCreates().map(h => [h.incident.id, h.matches.map(m => m.id)])).toEqual([[inc.id, ['m1']]])
  expect(createStatus(inc.id)).toBe('Zuordnung offen')

  // held: a reconnect and a queued edit never send it again, and the edit stays with its outbox
  await flushCreates()
  await expect(apiPost(journal, {})).rejects.toMatchObject({ status: 0 })
  expect(fetch).toHaveBeenCalledTimes(1)

  // a restart shows the same question without asking the server
  setCreateOwner(null)
  expect(heldCreates()).toEqual([])
  setCreateOwner('held-operator')
  await localIncidentList()
  expect(heldCreates().map(h => h.matches.map(m => m.id))).toEqual([['m1']])
  expect(fetch).toHaveBeenCalledTimes(1)

  // the consent names m1; the server meanwhile holds a second match and asks again
  fetch.mockResolvedValueOnce(held('m1', 'm2'))
  expect(await publishSeparately(inc.id)).toBe('held')
  expect(heldCreates().map(h => h.matches.map(m => m.id))).toEqual([['m1', 'm2']])

  expect(await publishSeparately(inc.id)).toBe('published')
  expect(sent()).toEqual([['/api/incidents', null], ['/api/incidents', 'm1'], ['/api/incidents', 'm1,m2']])
  expect(heldCreates()).toEqual([])
  expect(createStatus(inc.id)).toBeNull()
  await apiPost(journal, {})
  expect(fetch.mock.lastCall?.[0]).toBe(journal)
})

it('honours the decision pending in another tab when this tab reconnects', async () => {
  const owner = 'second-tab'
  const { inc, fetch } = await offlineEinsatz(owner)
  const matches = [{ id: 'm1', title: 'Brand', started_at: inc.started_at }]
  const receipt = { meta: inc, body: { id: inc.id, title: inc.title }, review: { matches } }
  await idbSet('kp-front-create-' + owner, [receipt])
  await flushCreates()
  expect(fetch).not.toHaveBeenCalled()
  expect(heldCreates()[0].matches).toEqual(matches)

  // The other tab started filing the original after this tab showed the comparison.
  await idbSet('kp-front-create-' + owner, [{ ...receipt, review: { matches, attachingTo: 'm1' } }])
  expect(await publishSeparately(inc.id)).toBe('refused')
  expect(heldCreates()[0].attachingTo).toBe('m1')
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps a Beilage destination that another tab saved while the duplicate check was running', async () => {
  const owner = 'late-hold'
  const { inc, fetch } = await offlineEinsatz(owner)
  const review = { matches: [{ id: 'm1', title: 'Brand', started_at: inc.started_at }], attachingTo: 'm1' }
  fetch.mockImplementationOnce(async () => {
    await idbSet('kp-front-create-' + owner, [{ meta: inc, body: { id: inc.id, title: inc.title }, review }])
    return held('m2')
  })
  await flushCreates()
  expect(heldCreates()[0].attachingTo).toBe('m1')
  setCreateOwner(null)
  setCreateOwner(owner)
  expect(await localIncidentList()).toEqual([])
  expect(heldCreates()[0].attachingTo).toBe('m1')
})

it('sends the original offline start when the operator left the alarm time empty', async () => {
  const { inc, fetch } = await offlineEinsatz('start-operator')
  await flushCreates()
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).started_at).toBe(inc.started_at)
})

it.each([false, true])('acknowledges only the create when the map has edits: %s', async (edited) => {
  const owner = 'offline-workspace-' + edited
  setWorkspaceCacheOwner(owner)
  const { inc, fetch } = await offlineEinsatz(owner)
  const sync = new WorkspaceSync(inc.id)
  try {
    await sync.init()
    fetch.mockResolvedValueOnce(held('server'))
    await flushCreates()
    expect(sync.syncStatus).toBe('pending')
    if (edited) sync.save({ note: 'Hydrant 12' })
    expect(await publishSeparately(inc.id)).toBe('published')
    expect(sync.syncStatus).toBe(edited ? 'pending' : 'synced')
    expect(sync.hasUnsynced).toBe(edited)
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally { sync.dispose() }
})

it('keeps the hold when the consent does not reach the server', async () => {
  const { inc, fetch } = await offlineEinsatz('unreached-operator')
  fetch.mockResolvedValueOnce(held('m1'))
  await flushCreates()
  fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  expect(await publishSeparately(inc.id)).toBe('unreached')
  expect(heldCreates().map(h => h.incident.id)).toEqual([inc.id])
  // an Einsatz that is not held has nothing to consent to
  expect(await publishSeparately('unknown')).toBe('refused')
})

it('shows a hold it cannot read as a refusal and keeps the receipt', async () => {
  const { inc, fetch } = await offlineEinsatz('unreadable-operator')
  fetch.mockResolvedValueOnce(Response.json({ detail: { code: 'possible_duplicate', message: 'Zuordnung prüfen', matches: [{ id: 'm1' }] } }, { status: 409 }))
  await flushCreates()
  expect(heldCreates()).toEqual([])
  expect(createStatus(inc.id)).toBe('Zuordnung prüfen')
  expect(await localIncidentList()).toEqual([inc])
})

it('reads a create slot that is not a list as holding no receipt', async () => {
  await idbSet('kp-front-create-corrupt-operator', { not: 'a list' })
  setCreateOwner('corrupt-operator')
  expect(await localIncidentList()).toEqual([])
  expect(heldCreates()).toEqual([])
})

it('keeps one start time for every try when the first POST got no answer', async () => {
  const fetch = vi.fn((_path: string, _init?: RequestInit) => Promise.resolve(Response.json({})))
  fetch.mockRejectedValueOnce(new TypeError('no route'))
  vi.stubGlobal('fetch', fetch)
  setCreateOwner('dead-link-operator')
  const inc = await createOrKeep({ title: 'Probe' })
  await flushCreates()
  const bodies = fetch.mock.calls.map(([, init]) => init?.body)
  expect(bodies).toEqual([bodies[0], bodies[0]])
  expect(JSON.parse(String(bodies[0])).started_at).toBe(inc.started_at)
})

it('drops a queued write when the operator signs out while its create is on the way', async () => {
  const { fetch, journal } = await offlineEinsatz('leaving-operator')
  let answer = (_: Response) => {}
  fetch.mockReturnValueOnce(new Promise<Response>(resolve => { answer = resolve }))
  const write = apiPost(journal, {})
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  setCreateOwner('next-operator')
  answer(Response.json({}))
  await expect(write).rejects.toMatchObject({ status: 0 })
  expect(fetch).toHaveBeenCalledOnce()
})

it('follows a publish that another tab made', async () => {
  const { inc } = await offlineEinsatz('two-tabs-operator')
  const published = vi.fn()
  const off = subscribeCreates(published)
  await idbSet('kp-front-create-two-tabs-operator', [])
  const otherTab = new BroadcastChannel('kp-front-creates')
  otherTab.postMessage(inc.id)
  await vi.waitFor(() => expect(published).toHaveBeenCalledWith(inc.id))
  expect(await localIncidentList()).toEqual([])
  otherTab.close(); off()
})

it('shows the drafts of the editor who is signed in when a slow list lands, not of the one before', async () => {
  const { inc, fetch } = await offlineEinsatz('first-editor')
  let answer: ((r: Response) => void) | undefined
  fetch.mockImplementation((_path, init) => init?.method === 'POST'
    ? Promise.reject(new TypeError('no route')) : new Promise<Response>(resolve => { answer = resolve }))
  const boot = listIncidentsShared()
  await vi.waitFor(() => expect(answer).toBeDefined())
  expect(await localIncidentList()).toEqual([inc])
  setCreateOwner('second-editor')
  answer?.(Response.json([]))
  expect((await boot).list).toEqual([])
})

it('sends no Rapport to the station printer while the Einsatz waits for the operator', async () => {
  const { inc, fetch } = await offlineEinsatz('printing-operator')
  fetch.mockResolvedValueOnce(held('m1'))
  await flushCreates()
  await expect(enqueuePrint(editorPrintTransport(), inc.id, {})).rejects.toMatchObject({ status: 0 })
  expect(fetch).toHaveBeenCalledOnce()
})

it('keeps no note of a save that waited for the create, so the one whose answer was lost is found', async () => {
  setWorkspaceCacheOwner('notes')
  const { inc, fetch } = await offlineEinsatz('notes')
  const symbols = (...ids: string[]) => ({ objects: ids.map(id => ({ id, entity: { id, kind: 'symbol', layer: 'lage', coord: [7.5, 47.5], symbol: 'TLF' } })) })
  let linked = false
  let loseAnswer = true
  let stored: { workspace: unknown; rev: number; save?: string } = { workspace: null, rev: 0 }
  fetch.mockImplementation(async (path, init) => {
    if (!linked) throw new TypeError('Failed to fetch')
    if (path === '/api/incidents') return Response.json({})
    if (init?.method !== 'PUT') return Response.json({ workspace: stored.workspace, workspace_rev: stored.rev, next_save: stored.save })
    const body = JSON.parse(String(init.body)) as { workspace: unknown; base_rev: number; save: string }
    if (body.base_rev !== stored.rev) return Response.json({ detail: 'veraltet' }, { status: 409 })
    stored = { workspace: body.workspace, rev: stored.rev + 1, save: body.save }
    if (loseAnswer) { loseAnswer = false; throw new TypeError('Failed to fetch') }
    return Response.json({ workspace: null, workspace_rev: stored.rev })
  })
  const sync = new WorkspaceSync(inc.id, { debounceMs: 60_000 })
  try {
    await sync.init()
    // four states without a link, then back to the second one: it leaves, and its answer is lost
    for (const state of [['a'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c', 'd']]) {
      sync.save(symbols(...state))
      await sync.flush()
    }
    linked = true
    sync.save(symbols('a', 'b'))
    await sync.flush()
    expect(stored.rev).toBe(1)
    // «b» is deleted and «e» placed before the next try: the server's «b» is this device's own older save
    sync.save(symbols('a', 'e'))
    await sync.flush()
    expect((stored.workspace as { objects: { id: string }[] }).objects.map(o => o.id)).toEqual(['a', 'e'])
    expect(sync.hasUnsynced).toBe(false)
  } finally {
    sync.dispose()
  }
})

// The page can restart while a create is on its way: the form's draft still has the id it was sent with.
it.each<[string, Record<string, string>]>([
  ['nothing', {}],
  ['the address', { address: 'Teststrasse 9' }],
])('a create sent again under its first id opens the server\'s Einsatz, and sends up what the person changed since: %s', async (_case, changed) => {
  const id = '5f0c8e0e-6f0f-4b57-9c55-3a2b8b6d1c01'
  // another tablet corrected the title in between
  let made: Record<string, unknown> = { id, title: 'Brand Dachstock, 2 Personen', address: 'Teststrasse 2', started_at: '2026-12-28T01:00:00+00:00' }
  const writes: [string, unknown][] = []
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init?: RequestInit) => {
    if (init?.method && init.body) writes.push([init.method, JSON.parse(String(init.body))])
    if (init?.method === 'POST') return Response.json({ detail: 'Einsatz-ID bereits vergeben.' }, { status: 409 })
    if (init?.method === 'PATCH') made = { ...made, ...JSON.parse(String(init.body)) as object }
    return Response.json(made)
  }))
  setCreateOwner('restarted')
  const inc = await createOrKeep({ id, title: 'Brand Dachstock', address: 'Teststrasse 2', ...changed, started_at: '2026-12-28T01:00:00.000Z' }, changed)
  expect(inc).toMatchObject({ id, title: 'Brand Dachstock, 2 Personen', address: 'Teststrasse 2', ...changed })
  expect(writes.map(([method]) => method)).toEqual(changed.address ? ['POST', 'PATCH'] : ['POST'])
  if (changed.address) expect(writes[1][1]).toEqual(changed)
})

it('a create sent again under the id of a draft that waits for the network does not wait twice', async () => {
  const { inc } = await offlineEinsatz('waiting')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  expect((await createOrKeep({ id: inc.id, title: 'Brand Dachstock', address: 'Teststrasse 2' })).id).toBe(inc.id)
  expect(await localIncidentList()).toHaveLength(1)
})

it('an offline retry of a create that had reached the server publishes only what the person changed', async () => {
  const id = '5f0c8e0e-6f0f-4b57-9c55-3a2b8b6d1c02', journal = `/api/incidents/${id}/journal`
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const writes: [string, string, unknown][] = []
  let edits = false
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    writes.push([init?.method ?? 'GET', path, JSON.parse(String(init?.body))])
    if (path === '/api/incidents') return Response.json({ detail: 'Einsatz-ID bereits vergeben.' }, { status: 409 })
    if (init?.method === 'PATCH' && !edits) throw new TypeError('Failed to fetch')
    return Response.json({})
  }))
  setCreateOwner('retry-offline')
  await createOrKeep({ id, title: 'Brand Dachstock', address: 'Teststrasse 9' }, { address: 'Teststrasse 9' })
  link.mockReturnValue(true)
  await flushCreates() // the edit does not get through: the Einsatz keeps waiting
  expect(await localIncidentList()).toHaveLength(1)
  edits = true
  await apiPost(journal, {})
  expect(await localIncidentList()).toEqual([])
  expect(writes.map(([method, path]) => `${method} ${path}`)).toEqual([
    'POST /api/incidents', `PATCH /api/incidents/${id}`, 'POST /api/incidents', `PATCH /api/incidents/${id}`, `POST ${journal}`,
  ])
  expect(writes[3][2]).toEqual({ address: 'Teststrasse 9' })
})

it.each(['the answer of the server', 'the drafts of the phone'])('another account signed in during the wait for %s: the correction is not sent', async (wait) => {
  const id = '5f0c8e0e-6f0f-4b57-9c55-3a2b8b6d1c03', slow = wait.startsWith('the answer')
  let reply!: (answer: Response) => void
  const answer = new Promise<Response>((resolve) => { reply = resolve })
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ detail: 'Einsatz-ID bereits vergeben.' }, { status: 409 })
    return !init?.method || init.method === 'GET' ? answer : Response.json({ id, path })
  })
  vi.stubGlobal('fetch', fetch)
  setCreateOwner('first')
  const create = createOrKeep({ id, title: 'Brand Dachstock' }, { address: 'Teststrasse 9' })
  if (slow) await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  setCreateOwner('second')
  reply(Response.json({ id }))
  await expect(create).rejects.toMatchObject({ status: 403 })
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toEqual([])
  // whatever still went out names the account it came from, and the server refuses it for another
  for (const [, init] of fetch.mock.calls.filter(([, i]) => i?.method === 'POST')) expect(new Headers(init?.headers).get('X-Create-Owner')).toBe('first')
})
