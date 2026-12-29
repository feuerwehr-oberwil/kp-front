// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyWorkspaceSteps, checkOf, diffWorkspace, storedText, type Step } from './workspaceChanges'

// TWO DEVICES THAT EXCHANGE DIFFERENCES (docs/sync-and-offline.md · «The difference instead of the
// blob»). Each device is a page of its own: its own copy of the modules (so its own memory of the
// server's blob), its own IndexedDB, a REAL engine over the REAL transport and fetch wrapper. The
// server is one in-memory blob with the backend's contract; that its differences are written as
// the backend writes them is workspaceChanges.test.ts and backend/tests/test_workspace_changes.py.
//
// The one claim of every test: a device ends with exactly the server's blob – the text a download
// gives, key order included – and nobody's edit is lost. What the difference saves is asserted
// beside it, as the number of times a whole blob travelled.

type Row = { id: string } & Record<string, unknown>
type Ws = { objects: Row[]; trupps: Row[] } & Record<string, unknown>
/** `answered`: what a read brought. `sent`: what a save carried. */
type Request = { method: string; path: string; have: string | null; answered: 'whole' | 'changes' | 'none'; sent?: 'whole' | 'changes' | 'trupps'; status: number }

/** A body as the backend reads it (app/storable_body): no zero bytes, no half emojis. */
const storable = (text: string) => JSON.parse(text, (_key, v: unknown) => (typeof v === 'string' ? v.replace(/\0|\p{Surrogate}/gu, '') : v)) as unknown

class Server {
  blobs = new Map<string, { text: string; rev: number; closed?: boolean }>()
  /** what each revision changed, per Einsatz: in the memory of the process */
  record = new Map<string, Map<number, string>>()
  saves = new Map<string, string | null>()
  writers = new Map<string, string | null>()
  log: Request[] = []
  /** a build from before the differences: it does not know the question */
  older = false
  offline = false
  /** the save lands, and its answer is lost on the way back */
  loseAnswer = false
  /** the next saves are answered with this, and nothing is stored */
  refuse: { status: number; body: unknown } | null = null

  restart() { this.record.clear(); this.writers.clear() }
  ws(id = 'inc') { return JSON.parse(this.blobs.get(id)!.text) as Ws }
  put(id: string, ws: unknown, writer: string | null = null, save: string | null = null) {
    const at = this.blobs.get(id)!
    const steps = diffWorkspace(JSON.parse(at.text), JSON.parse(JSON.stringify(ws)))
    at.text = storedText(ws)
    at.rev += 1
    if (!this.record.has(id)) this.record.set(id, new Map())
    this.record.get(id)!.set(at.rev, JSON.stringify(steps))
    this.saves.set(`${id}/${at.rev}`, save)
    this.writers.set(`${id}/${at.rev}`, writer)
  }

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input, 'http://kp.test')
    const method = init.method ?? 'GET'
    const [, , , id, , slice] = url.pathname.split('/')
    const have = url.searchParams.get('have')
    const entry: Request = { method, path: slice ?? '', have, answered: 'none', status: 0 }
    this.log.push(entry)
    if (this.offline) throw new TypeError('Failed to fetch')
    const at = this.blobs.get(id)!
    const answer = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      entry.status = status
      return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'X-Incident-Open': at.closed ? '0' : '1', ...headers } })
    }
    if (method === 'GET') {
      const since = url.searchParams.get('since')
      const writer = url.searchParams.get('writer')
      if (since !== null) {
        if (Number(since) === at.rev) return answer(304)
        const revs = Array.from({ length: Math.max(0, at.rev - Number(since)) }, (_, i) => Number(since) + 1 + i)
        if (writer && revs.length && revs.every((r) => this.writers.get(`${id}/${r}`) === writer)) return answer(304, undefined, { 'X-Workspace-Rev': String(at.rev) })
      }
      const after = url.searchParams.get('after')
      const named = after === null ? {} : { next_save: this.saves.get(`${id}/${Number(after) + 1}`) ?? null }
      const from = have === null || this.older ? -1 : Number(have)
      const known = from < 0 || from > at.rev ? [undefined] : Array.from({ length: at.rev - from }, (_, i) => this.record.get(id)?.get(from + 1 + i))
      if (known.every((s) => s !== undefined)) {
        entry.answered = 'changes'
        return answer(200, { workspace_rev: at.rev, ...named, changes: known.map((s) => JSON.parse(s!) as Step[]), check: checkOf(at.text) })
      }
      entry.answered = 'whole'
      return answer(200, { workspace: JSON.parse(at.text), workspace_rev: at.rev, ...named, ...(have === null || this.older ? {} : { changes: null }) })
    }
    const text = init.body instanceof Blob ? await new Response(init.body.stream().pipeThrough(new DecompressionStream('gzip'))).text() : String(init.body)
    const body = storable(text) as { workspace?: Ws; trupps?: Row[]; changes?: Step[]; check?: string; base_rev: number; save?: string }
    const writer = (init.headers as Record<string, string>)['X-Workspace-Writer'] ?? null
    entry.sent = body.changes ? 'changes' : body.trupps ? 'trupps' : 'whole'
    if (slice === 'changes' && this.older) return answer(404, { detail: 'Not Found' })
    if (this.refuse) return answer(this.refuse.status, this.refuse.body)
    if (body.base_rev !== at.rev) return answer(409, { detail: { message: 'Workspace wurde zwischenzeitlich geändert', server_rev: at.rev } })
    let next: unknown = slice === 'trupps' ? { ...this.ws(id), trupps: body.trupps } : body.workspace
    if (body.changes) {
      try { next = applyWorkspaceSteps(this.ws(id), body.changes) } catch { return answer(422, { detail: { code: 'workspace_changes_mismatch' } }) }
      if (checkOf(storedText(next)) !== body.check) return answer(422, { detail: { code: 'workspace_changes_mismatch' } })
    }
    this.put(id, next, writer, body.save ?? null)
    if (this.loseAnswer) { this.loseAnswer = false; throw new TypeError('Failed to fetch') }
    return answer(200, { workspace: null, workspace_rev: at.rev })
  }
}

let server: Server
/** …of the running test: one that waits to send again would send into the next test's server */
let engines: { dispose(): void }[] = []
const START = (): Ws => ({
  schemaVersion: 4,
  objects: Array.from({ length: 40 }, (_, i) => ({ id: `o${i}`, entity: { kind: 'symbol', coord: [7.55 + i / 7000, 47.5], label: `Objekt ${i}` } })),
  trupps: [{ id: 't1', name: 'Trupp 1', n: 1 }, { id: 't2', name: 'Trupp 2', n: 1 }],
  board: { 'plan-2': [{ id: 'a1', x: 0.00001234 }], eg: [] },
})

/** A page: its own modules, its own storage (`disk`: the storage of an earlier page, for a reload). */
async function openPage(id = 'inc', disk = new IDBFactory()) {
  vi.resetModules()
  vi.stubGlobal('indexedDB', disk)
  const { WorkspaceSync } = await import('./workspaceSync')
  const { pollWorkspaceSince } = await import('./workspace')
  const page = { disk, pollWorkspaceSince, WorkspaceSync, sync: null as unknown as InstanceType<typeof WorkspaceSync>, shown: {} as Ws }
  await switchTo(page, id)
  return page
}
type Page = Awaited<ReturnType<typeof openPage>>
async function switchTo(page: Omit<Page, 'sync'> & { sync: Page['sync'] | null }, id: string) {
  page.sync?.dispose()
  const sync = page.sync = new page.WorkspaceSync(id, { debounceMs: 60_000 })
  engines.push(sync)
  sync.onApplyMerged = (ws) => { page.shown = ws as Ws }
  page.shown = ((await sync.init()).workspace ?? {}) as Ws
}
/** One round of the live follow, as useIncidentSync does it (held or not is not the question here). */
async function follow(page: Page, id = 'inc') {
  const res = await page.pollWorkspaceSince(id, page.sync.rev, { writer: page.sync.writerId, open: true })
  if (!res || 'ownRev' in res || page.sync.hasUnsynced || res.workspace_rev <= page.sync.rev) return
  page.sync.adoptServer(res.workspace ?? {}, res.workspace_rev)
  page.shown = res.workspace as Ws
}
async function edit(page: Page, change: (ws: Ws) => Ws, { send = true } = {}) {
  page.shown = change(page.shown)
  page.sync.save(page.shown)
  if (send) await page.sync.flush()
}
const label = (id: string, text: string) => (ws: Ws): Ws => ({ ...ws, objects: ws.objects.map((o) => (o.id === id ? { ...o, entity: { ...(o.entity as object), label: text } } : o)) })
const add = (id: string) => (ws: Ws): Ws => ({ ...ws, objects: [...ws.objects, { id, entity: { label: id } }] })
const labelOf = (ws: Ws, id: string) => (ws.objects.find((o) => o.id === id)?.entity as { label: string } | undefined)?.label
/** The claim: what this device holds is the server's blob, to the letter. */
const holdsTheServersBlob = (page: Page, id = 'inc') => expect(JSON.stringify(page.shown)).toBe(JSON.stringify(server.ws(id)))
const sent = () => server.log.flatMap((r) => r.sent ?? []) // (one that reached the server)
const wholeDownloads = () => server.log.filter((r) => r.answered === 'whole').length

// the first load of the engine's modules takes seconds on a busy machine: not on the first test's clock
beforeAll(async () => { await import('./workspaceSync') }, 60_000)
beforeEach(() => {
  server = new Server()
  server.blobs.set('inc', { text: storedText(START()), rev: 5 })
  vi.stubGlobal('fetch', vi.fn(server.fetch))
})
afterEach(() => {
  for (const engine of engines) engine.dispose()
  engines = []
  vi.unstubAllGlobals()
})

describe('the follow', () => {
  it('two devices: every change of the other one arrives, and no blob is downloaded for it', async () => {
    const [a, b] = [await openPage(), await openPage()]
    expect(wholeDownloads()).toBe(2) // each start, with nothing stored
    for (let i = 0; i < 6; i++) {
      await edit(i % 2 ? b : a, i === 3 ? add('neu') : label(`o${i}`, `Runde ${i}`))
      await follow(i % 2 ? a : b)
      holdsTheServersBlob(i % 2 ? a : b)
    }
    expect(labelOf(a.shown, 'o4')).toBe('Runde 4')
    expect(labelOf(a.shown, 'neu')).toBe('neu')
    expect(wholeDownloads()).toBe(2)
  })

  it('offline and back: the changes of all the revisions missed, under the edit made offline', async () => {
    const [a, b] = [await openPage(), await openPage()]
    await edit(b, label('o1', 'offline von b'), { send: false })
    for (let i = 10; i < 15; i++) await edit(a, label(`o${i}`, 'von a'))
    await b.sync.flush() // the conflict: b reads, merges, saves
    await follow(a)
    holdsTheServersBlob(a)
    expect([labelOf(server.ws(), 'o1'), labelOf(server.ws(), 'o14')]).toEqual(['offline von b', 'von a'])
    expect(labelOf(b.shown, 'o14')).toBe('von a')
    expect(wholeDownloads()).toBe(2)
  })

  it('a reload with a stored copy: what changed since, not the blob', async () => {
    const [a, b] = [await openPage(), await openPage()]
    await edit(b, label('o1', 'vor dem Neuladen'))
    b.sync.dispose()
    await edit(a, label('o2', 'währenddessen'))
    const again = await openPage('inc', b.disk)
    holdsTheServersBlob(again)
    expect(labelOf(again.shown, 'o2')).toBe('währenddessen')
    expect(wholeDownloads()).toBe(2)
  })

  it('a lost answer: the save that landed is recognised, and what was taken back stays taken back', async () => {
    const [a, b] = [await openPage(), await openPage()]
    server.loseAnswer = true
    await edit(a, add('versehentlich'))
    expect(server.ws().objects.some((o) => o.id === 'versehentlich')).toBe(true)
    await edit(b, label('o1', 'von b')).catch(() => {}) // b is behind: merges, saves
    await edit(a, (ws) => ({ ...ws, objects: ws.objects.filter((o) => o.id !== 'versehentlich') }))
    await follow(b)
    holdsTheServersBlob(b)
    expect(labelOf(server.ws(), 'versehentlich')).toBeUndefined()
    expect(labelOf(a.shown, 'o1')).toBe('von b')
    expect(wholeDownloads()).toBe(2)
  })

  it('a server restart: whoever is behind gets the blob, whoever is not gets nothing', async () => {
    const [a, b] = [await openPage(), await openPage()]
    await edit(a, label('o1', 'vor dem Neustart'))
    server.restart()
    await follow(b)
    holdsTheServersBlob(b)
    expect(wholeDownloads()).toBe(3)
    await edit(a, label('o2', 'danach'))
    await follow(b)
    holdsTheServersBlob(b)
    expect(wholeDownloads()).toBe(3)
  })

  it('a server restart that lost revisions (a backup): the numbers come again, the blob is another one', async () => {
    const [a, b] = [await openPage(), await openPage()]
    await edit(a, label('o1', 'verloren'))
    await follow(b)
    // back at revision 5, then two other saves: revision 7 follows on a 6 that b does not know
    server.blobs.set('inc', { text: storedText(START()), rev: 5 })
    server.restart()
    server.put('inc', label('o1', 'nach dem Backup')(START()))
    server.put('inc', label('o9', 'weiter')(server.ws()))
    await follow(b)
    holdsTheServersBlob(b)
    expect(labelOf(b.shown, 'o1')).toBe('nach dem Backup')
    // the changes were sent, did not lead to the blob, and all of it was asked for at once
    expect(server.log.slice(-2).map((r) => [r.answered, r.have])).toEqual([['changes', '6'], ['whole', null]])
  })

  it('a switch of the Einsatz: the copy of one is never the start for another', async () => {
    server.blobs.set('zwei', { text: storedText(label('o1', 'anderer Einsatz')(START())), rev: 5 })
    const [a, b] = [await openPage(), await openPage()]
    await switchTo(b, 'zwei')
    expect(server.log[server.log.length - 1]).toMatchObject({ have: '-1', answered: 'whole' })
    holdsTheServersBlob(b, 'zwei')
    await edit(a, label('o2', 'im ersten'))
    await switchTo(b, 'inc') // its own stored copy of the first one, one revision behind
    holdsTheServersBlob(b)
    expect(server.log[server.log.length - 1]).toMatchObject({ have: '5', answered: 'changes' })
  })

  it('an older server: it does not know the question, and everything is as before', async () => {
    server.older = true
    const [a, b] = [await openPage(), await openPage()]
    await edit(a, label('o1', 'neu'))
    await follow(b)
    holdsTheServersBlob(b)
    expect(server.log.every((r) => r.answered !== 'changes')).toBe(true)
    // …and it is updated while the devices run
    server.older = false
    await edit(b, label('o2', 'zurück'))
    await follow(a)
    holdsTheServersBlob(a)
    expect(server.log[server.log.length - 1].answered).toBe('changes')
  })

  it('a copy that somebody changed in place is noticed: the blob is asked for', async () => {
    const [a, b] = [await openPage(), await openPage()]
    b.shown.objects[7].entity = { label: 'im Speicher verändert' }
    await edit(a, label('o1', 'von a'))
    await follow(b)
    holdsTheServersBlob(b)
    expect(server.log.slice(-2).map((r) => r.answered)).toEqual(['changes', 'whole'])
  })
})

describe('the save', () => {
  it('two devices take turns: each save is what it changes, and both end with the same blob', async () => {
    const [a, b] = [await openPage(), await openPage()]
    for (let i = 0; i < 6; i++) {
      const [one, other] = i % 2 ? [b, a] : [a, b]
      await edit(one, i === 2 ? add('neu') : i === 3 ? (ws) => ({ ...ws, objects: ws.objects.filter((o) => o.id !== 'o5') }) : label(`o${i}`, `Runde ${i}`))
      expect(storedText(one.shown)).toBe(server.blobs.get('inc')!.text)
      await follow(other)
      holdsTheServersBlob(other)
    }
    expect(sent()).toEqual(Array(6).fill('changes'))
    expect(wholeDownloads()).toBe(2)
  })

  it('both save on one revision: the second merges and saves again, still as changes', async () => {
    const [a, b] = [await openPage(), await openPage()]
    await edit(a, label('o1', 'von a'))
    await edit(b, label('o2', 'von b'))
    await vi.waitFor(() => expect(b.sync.hasUnsynced).toBe(false))
    await follow(a)
    holdsTheServersBlob(a)
    expect([labelOf(server.ws(), 'o1'), labelOf(server.ws(), 'o2')]).toEqual(['von a', 'von b'])
    expect(server.log.filter((r) => r.method === 'PUT').map((r) => [r.sent, r.status])).toEqual([['changes', 200], ['changes', 409], ['changes', 200]])
  })

  it('a save of the Trupps in between: the next one still knows the server\'s blob', async () => {
    const [a, b] = [await openPage(), await openPage()]
    await edit(a, (ws) => ({ ...ws, trupps: ws.trupps.map((t) => ({ ...t, n: 2 })) }))
    await edit(a, label('o1', 'danach'))
    await follow(b)
    holdsTheServersBlob(b)
    expect(sent()).toEqual(['trupps', 'changes'])
  })

  it('offline and back, a lost answer, a server restart: the difference needs nothing the server could forget', async () => {
    const [a, b] = [await openPage(), await openPage()]
    server.offline = true
    await edit(a, label('o1', 'offline')).catch(() => {})
    server.offline = false
    server.restart()
    server.loseAnswer = true
    await a.sync.flush().catch(() => {})
    await edit(a, label('o2', 'nach der verlorenen Antwort'))
    await vi.waitFor(() => expect(a.sync.hasUnsynced).toBe(false))
    await follow(b)
    holdsTheServersBlob(b)
    expect([labelOf(server.ws(), 'o1'), labelOf(server.ws(), 'o2')]).toEqual(['offline', 'nach der verlorenen Antwort'])
    expect(new Set(sent())).toEqual(new Set(['changes']))
  })

  it('a server that is rolled back to an older build: the whole blob, from the first refusal on', async () => {
    const a = await openPage()
    await edit(a, label('o1', 'mit dem neuen Server'))
    server.older = true
    await edit(a, label('o2', 'mit dem alten'))
    await edit(a, label('o3', 'nochmals'))
    expect(sent()).toEqual(['changes', 'changes', 'whole', 'whole'])
    expect(storedText(a.shown)).toBe(server.blobs.get('inc')!.text)
  })

  it('an older server from the start is never asked', async () => {
    server.older = true
    const a = await openPage()
    await edit(a, label('o1', 'neu'))
    expect(sent()).toEqual(['whole'])
  })

  it('a copy that is not the server\'s: refused, and the blob goes whole in the same save', async () => {
    const a = await openPage()
    server.blobs.set('inc', { text: storedText(label('o9', 'eine andere Revision 5')(START())), rev: 5 })
    await edit(a, label('o1', 'von a'))
    expect(server.log.filter((r) => r.method === 'PUT').map((r) => [r.sent, r.status])).toEqual([['changes', 422], ['whole', 200]])
    expect(storedText(a.shown)).toBe(server.blobs.get('inc')!.text)
    expect(a.sync.hasUnsynced).toBe(false)
  })

  it.each([
    ['a closed Einsatz', 409, { detail: { code: 'incident_closed', message: 'geschlossen' } }],
    ['a refused role', 403, { detail: 'Keine Berechtigung' }],
    ['a server that restarts', 503, { detail: 'gleich wieder da' }],
  ])('%s is an answer to the save: it is not sent again in the other form', async (_name, status, body) => {
    const a = await openPage()
    server.refuse = { status, body }
    await edit(a, label('o1', 'x')).catch(() => {})
    expect(sent()[0]).toBe('changes')
    expect(sent().filter((s) => s === 'whole')).toEqual([])
  })

  it('refused after the person at the device changed: nothing goes out in the next person\'s name', async () => {
    const a = await openPage()
    const { setWorkspaceCacheOwner } = await import('./workspaceSync')
    server.refuse = { status: 422, body: { detail: { code: 'workspace_changes_mismatch' } } }
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const res = await server.fetch(input, init)
      setWorkspaceCacheOwner('die nächste Person') // signed in while the save was under way
      return res
    }))
    await edit(a, label('o1', 'von der ersten Person')).catch(() => {})
    expect(sent()).toEqual(['changes'])
    expect(a.sync.hasUnsynced).toBe(true) // the draft stays, for its owner
  })

  it('a text the server cleans: saved once, no conflict, and every device ends with the clean one', async () => {
    const [a, b] = [await openPage(), await openPage()]
    const puts = () => server.log.filter((r) => r.method === 'PUT').map((r) => [r.sent, r.status])
    await edit(a, label('o1', 'Rauch\0 im \ud83dKeller 🔥'))
    // the check of the changes covers the text as the device has it
    expect(puts()).toEqual([['changes', 422], ['whole', 200]])
    expect(labelOf(server.ws(), 'o1')).toBe('Rauch im Keller 🔥')
    await a.sync.flush()
    await follow(a) // only its own save: nothing to fetch, nothing to send again
    expect([a.sync.hasUnsynced, puts().length]).toEqual([false, 2])
    await follow(b)
    holdsTheServersBlob(b)
    await edit(b, label('o2', 'von b'))
    await edit(a, label('o3', 'von a')) // behind: merges, and takes the clean text with it
    await vi.waitFor(() => expect(a.sync.hasUnsynced).toBe(false))
    await follow(b)
    for (const page of [a, b]) expect(storedText(page.shown)).toBe(server.blobs.get('inc')!.text)
    expect([labelOf(server.ws(), 'o1'), labelOf(server.ws(), 'o2'), labelOf(server.ws(), 'o3')]).toEqual(['Rauch im Keller 🔥', 'von b', 'von a'])
  })

  it('a save of more steps than the server takes goes whole, however small they are', async () => {
    const many: Ws = { ...START(), objects: Array.from({ length: 3000 }, (_, i) => ({ id: `o${i}`, entity: { kind: 'symbol', coord: [7.55, 47.5], label: `Objekt ${i}` } })) }
    server.blobs.set('inc', { text: storedText(many), rev: 5 })
    const a = await openPage()
    const relabel = (n: number, text: string) => (ws: Ws): Ws => ({ ...ws, objects: ws.objects.map((o, i) => (i < n ? { ...o, entity: { ...(o.entity as object), label: text } } : o)) })
    await edit(a, relabel(300, 'x'))
    await edit(a, relabel(301, 'y'))
    expect(sent()).toEqual(['changes', 'whole'])
  })

  it('a save that changes most of the blob goes whole', async () => {
    const a = await openPage()
    await edit(a, (ws) => ({ ...ws, objects: ws.objects.map((o) => ({ ...o, entity: { label: 'alles neu', more: 'x'.repeat(50) } })) }))
    expect(sent()).toEqual(['whole'])
  })
})
