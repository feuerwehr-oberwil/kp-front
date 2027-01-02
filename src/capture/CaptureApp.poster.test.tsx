// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { Blob as NodeBlob } from 'node:buffer'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import CaptureApp from './CaptureApp'
import type { Workspace } from '../lib/incidents'
import * as printRelay from '../lib/printRelay'
import { CaptureError, captureApi } from '../lib/captureClient'
import { loadFailed } from '../lib/captureFailed'
import { keptDrafts, loadDraft, saveDraft } from '../lib/captureDraft'
import { __resetIdbForTests } from '../lib/idb'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { deriveCurrentMittel, mittelKey } from '../lib/mittel'
import type { MittelEntry } from '../types'
import { clearToasts } from '../test/clearToasts'

/** the PDF module, still loading until `ready()` */
const pdf = vi.hoisted(() => {
  let ready = () => {}
  const loading = new Promise<void>((done) => { ready = done })
  return { loading, ready, download: vi.fn(async () => {}) }
})
vi.mock('../lib/reportPdfDirect', async () => {
  await pdf.loading
  return { downloadDirectReportPdf: pdf.download }
})

vi.mock('../lib/imagePrep', () => ({ prepareUploadImage: async () => new Blob(['jpeg'], { type: 'image/jpeg' }) })) // jsdom decodes no picture

// The page loads this chunk at its first save. Here it is loaded before, so no test pays for it.
beforeAll(() => import('../lib/report'))

// The empty crew poster (owner's mock pick kpf-04 C, 13.12.2026): it says that the list re-reads
// by itself, when it last read, and offers the same read by hand.
describe('CaptureApp · the empty poster', () => {
  const C = appConfig.copy.capture
  beforeEach(() => {
    window.history.pushState({}, '', '/e/posterTesttoken01')
    vi.spyOn(captureApi, 'incidents').mockResolvedValue([])
    vi.spyOn(captureApi, 'roster').mockResolvedValue([])
    vi.spyOn(captureApi, 'config').mockResolvedValue({})
  })
  afterEach(async () => {
    await clearToasts()
    vi.restoreAllMocks()
    window.history.pushState({}, '', '/')
  })

  it('says it refreshes itself, when it last checked, and «Jetzt prüfen» reads the list again', async () => {
    render(<CaptureApp />)
    await screen.findByText(C.listLive)
    expect(screen.getByText(/^Zuletzt geprüft \d\d:\d\d Uhr$/)).toBeTruthy()
    const reads = vi.mocked(captureApi.incidents).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: C.listCheckNow }))
    await waitFor(() => expect(vi.mocked(captureApi.incidents).mock.calls.length).toBe(reads + 1))
    await screen.findByRole('button', { name: C.listCheckNow }) // back from «Wird geprüft …»
  })

  it('a tap while a poll reads stays «Wird geprüft …» until that read is back', async () => {
    let answer: (list: []) => void = () => {}
    vi.mocked(captureApi.incidents)
      .mockResolvedValueOnce([]) // the page's first load
      .mockImplementationOnce(() => new Promise((done) => { answer = done })) // the poll's first round
    render(<CaptureApp />)
    await screen.findByText(C.listLive)
    await waitFor(() => expect(vi.mocked(captureApi.incidents).mock.calls.length).toBe(2))
    fireEvent.click(screen.getByRole('button', { name: C.listCheckNow }))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByRole('button', { name: C.listChecking })).toBeTruthy()
    answer([])
    await screen.findByRole('button', { name: C.listCheckNow })
  })

  it('a failed tap says so; the time stays the last good read', async () => {
    render(<CaptureApp />)
    await screen.findByText(C.listLive)
    await waitFor(() => expect(vi.mocked(captureApi.incidents).mock.calls.length).toBe(2))
    const shown = screen.getByText(/^Zuletzt geprüft/).textContent
    vi.mocked(captureApi.incidents).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(screen.getByRole('button', { name: C.listCheckNow }))
    expect(await screen.findByText(C.listCheckFailed)).toBeTruthy()
    expect(screen.getByText(/^Zuletzt geprüft/).textContent).toBe(shown)
  })
})

// Polish sweep 22.12.2026: a server that restarts said «Link ungültig …», and the crew at the poster
// went looking for a new link. Only a refusal says that; everything else is the connection.
describe('CaptureApp · the first read fails', () => {
  const C = appConfig.copy.capture
  beforeEach(() => {
    window.history.pushState({}, '', '/e/posterTesttoken01')
    vi.spyOn(captureApi, 'roster').mockResolvedValue([])
    vi.spyOn(captureApi, 'config').mockResolvedValue({})
  })
  afterEach(async () => {
    await clearToasts()
    vi.restoreAllMocks()
    window.history.pushState({}, '', '/')
  })

  it.each([
    ['500', new CaptureError(500, '')],
    ['502', new CaptureError(502, '')],
    // a proxy's own words are no sentence for this page
    ['503 with a detail', new CaptureError(503, 'upstream connect error')],
    ['429', new CaptureError(429, '')],
    ['408', new CaptureError(408, '')],
    ['no connection', new TypeError('Failed to fetch')],
  ])('%s: the server is not reachable, and «Erneut versuchen» loads the list', async (_name, failure) => {
    const list = vi.spyOn(captureApi, 'incidents').mockRejectedValue(failure)
    render(<CaptureApp />)
    expect(await screen.findByText(C.loadFailedOffline)).toBeTruthy()
    expect(screen.queryByText(C.invalid)).toBeNull()
    list.mockResolvedValue([])
    fireEvent.click(screen.getByRole('button', { name: C.retry }))
    expect(await screen.findByText(C.listLive)).toBeTruthy()
  })

  it('loads the list by itself when the network is back, and never asks again after a refusal', async () => {
    const list = vi.spyOn(captureApi, 'incidents').mockRejectedValue(new TypeError('Failed to fetch'))
    render(<CaptureApp />)
    await screen.findByText(C.loadFailedOffline)
    list.mockRejectedValue(new CaptureError(404, ''))
    window.dispatchEvent(new Event('online'))
    expect(await screen.findByText(C.invalid)).toBeTruthy()
    const asked = list.mock.calls.length
    window.dispatchEvent(new Event('online'))
    expect(list.mock.calls.length).toBe(asked)
  })

  it.each([[401, 'Ungültiger Erfassungs-Token'], [403, 'Erfassung deaktiviert (kein Erfassungs-Token gesetzt)']])(
    'a poster that was replaced or switched off (%i) says so in plain words, and offers no second try', async (status, words) => {
      vi.spyOn(captureApi, 'incidents').mockRejectedValue(new CaptureError(status, words))
      render(<CaptureApp />)
      expect(await screen.findByText(C.invalid)).toBeTruthy()
      expect(screen.getByText(C.invalidHint)).toBeTruthy()
      expect(screen.queryByText(words)).toBeNull()
      expect(screen.queryByRole('button')).toBeNull()
    })

  it('a refusal without words of its own says the link is not valid', async () => {
    vi.spyOn(captureApi, 'incidents').mockRejectedValue(new CaptureError(404, ''))
    render(<CaptureApp />)
    expect(await screen.findByText(C.invalid)).toBeTruthy()
  })
})

describe('CaptureApp · direct attendance and the missing fields', () => {
  const C = appConfig.copy.capture
  const A = appConfig.copy.anwesenheit
  const name = 'Bach Lea'
  const alarm = new Date(Date.now() - 60_000).toISOString()
  let workspace: Workspace
  beforeEach(() => {
    window.history.pushState({}, '', '/e/posterTesttoken01')
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    vi.spyOn(printRelay, 'fetchPrintStatus').mockResolvedValue(null)
    vi.spyOn(captureApi, 'incidents').mockResolvedValue([{
      id: 'i1', title: 'Wasser im Keller', address: null, status: 'in_arbeit', source: 'divera', started_at: alarm,
      divera_id: null, type: null, priority: null, lat: null, lng: null, source_ref: null, auto_opened: true,
      closed_at: null, report_done_at: null, created_by: null,
      editor_opened_at: alarm, is_archived: false, is_exercise: false, workspace_rev: 0, created_at: alarm, updated_at: alarm,
    }])
    vi.spyOn(captureApi, 'roster').mockResolvedValue([{ id: 'p1', display_name: name }])
    vi.spyOn(captureApi, 'config').mockResolvedValue({})
    workspace = {}
    const accepted = new Set<string>()
    vi.spyOn(captureApi, 'workspace').mockImplementation(async (_token, _id, op) => ({
      workspace, workspace_rev: 0, receipt: op && accepted.has(op) ? 'current' : 'missing',
    }))
    vi.spyOn(captureApi, 'putWorkspace').mockImplementation(async (_token, _id, next, _rev, op) => {
      if (op) accepted.add(op)
      workspace = next
      return { workspace, workspace_rev: 1 }
    })
    vi.spyOn(captureApi, 'appendJournal').mockResolvedValue({ latest_seq: 1 })
  })
  afterEach(async () => {
    await clearToasts()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    sessionStorage.clear() // text drafts
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    window.history.pushState({}, '', '/')
  })

  // The Einsatz leaves the poster by itself after some days (backend api/capture): what a phone still
  // holds for it must not vanish without a word.
  const beyond = () => new CaptureError(404, 'Einsatz hier nicht mehr erfassbar')

  it.each(['Zur Liste', 'a reload'])('an Einsatz that left the poster names the tap that did not arrive, also after %s', async (way) => {
    render(<CaptureApp />)
    const tap = await screen.findByText(A.ortScene)
    vi.mocked(captureApi.workspace).mockRejectedValue(beyond())
    fireEvent.click(tap)
    await screen.findByText(C.goneTitle)
    expect(screen.getByText(C.lostHead)).toBeTruthy()
    expect((await screen.findByRole('listitem')).textContent).toContain(name)
    expect(screen.queryByText(C.retry)).toBeNull()
    // the phone dropped the page, or «Zur Liste»: neither is a receipt. The list keeps the entry, with its Einsatz, until «Erledigt»
    if (way === 'Zur Liste') fireEvent.click(screen.getByRole('button', { name: C.goneBack }))
    else {
      cleanup()
      vi.mocked(captureApi.incidents).mockResolvedValue([])
      render(<CaptureApp />)
    }
    expect((await screen.findByText(new RegExp(`^Wasser im Keller: .*${name}`))).tagName).toBe('LI')
    fireEvent.click(screen.getByRole('button', { name: C.lostDone }))
    expect(screen.queryByText(C.lostHead)).toBeNull()
  })

  const offline = () => vi.mocked(captureApi.workspace).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  /** the phone dropped the page in the background and loads it again */
  const reload = () => { cleanup(); render(<CaptureApp />) }

  it('a tap that failed without signal is still offered after a reload, and keeps its time', async () => {
    render(<CaptureApp />)
    const tap = await screen.findByRole('button', { name: `${A.ortScene} – ${name}` })
    fireEvent.click(tap)
    await waitFor(() => expect(workspace.attendance).toHaveProperty('p1'))
    offline()
    fireEvent.click(screen.getByText(name))
    fireEvent.click(await screen.findByRole('button', { name: `${C.stateLeft} – ${name}` }))
    await screen.findByText(C.retry)
    const failedBy = Date.now()
    await new Promise((done) => setTimeout(done, 30))
    reload()
    fireEvent.click(await screen.findByText(C.retry))
    await waitFor(() => expect(workspace.attendance).toMatchObject({ p1: { status: 'left' } }))
    expect(Date.parse((workspace.attendance as Record<string, { leftAt: string }>).p1.leftAt)).toBeLessThanOrEqual(failedBy)
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    reload()
    await screen.findByText(name)
    expect(screen.queryByText(C.retry)).toBeNull()
  })

  it('a name picked while another entry is still being saved is saved after it', async () => {
    render(<CaptureApp />)
    const tap = await screen.findByRole('button', { name: `${A.ortScene} – ${name}` })
    let through = () => {}
    vi.mocked(captureApi.workspace).mockImplementationOnce(() => new Promise((done) => {
      through = () => done({ workspace, workspace_rev: 0, receipt: 'missing' })
    }))
    fireEvent.click(tap)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${appConfig.copy.modes.rapport}, `) })) })
    fireEvent.click(screen.getByText(C.rueckName))
    fireEvent.click(await screen.findByText(name, { selector: '.combo-menu *' }))
    through()
    await waitFor(() => expect(workspace.reportMeta).toMatchObject({ einsatzleiter: name }))
    expect(workspace.attendance).toHaveProperty('p1')
  })

  const photosOpen = async () => {
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${appConfig.copy.modes.rapport}, `) }))
    return document.querySelector<HTMLInputElement>('.cv-beilagen input[type=file]')!
  }

  const photoStore = () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('Blob', NodeBlob) // jsdom's own does not survive a store
    __resetIdbForTests()
    URL.createObjectURL ??= () => 'blob:photo'
    URL.revokeObjectURL ??= () => {}
  }
  const pick = (input: HTMLInputElement) => fireEvent.change(input, { target: { files: [new File(['jpeg'], 'schaden.jpg', { type: 'image/jpeg' })] } })

  it('a photo whose Beilage was saved by «Erneut versuchen» does not come back once deleted', async () => {
    photoStore()
    vi.spyOn(captureApi, 'uploadPhoto').mockResolvedValue({ id: 'm1', url: '/api/media/m1' })
    render(<CaptureApp />)
    const input = await photosOpen()
    offline()
    pick(input)
    fireEvent.click(await screen.findByText(C.retry))
    await waitFor(() => expect(workspace.attachments).toHaveLength(1))
    const bin = await screen.findByRole<HTMLButtonElement>('button', { name: C.beilagenRemove })
    await waitFor(() => expect(bin.disabled).toBe(false))
    fireEvent.click(bin)
    await waitFor(() => expect(workspace.attachments).toEqual([]))
    reload()
    await photosOpen()
    await act(async () => { await new Promise((done) => setTimeout(done, 100)) })
    expect(workspace.attachments).toEqual([])
  })

  it('a photo that did not upload stays on the phone, also over a reload, and goes up once', async () => {
    photoStore()
    const upload = vi.spyOn(captureApi, 'uploadPhoto').mockRejectedValue(new TypeError('Failed to fetch'))
    render(<CaptureApp />)
    pick(await photosOpen())
    expect(await screen.findByText(C.photoWaiting)).toBeTruthy()
    expect(await screen.findByText(C.retry)).toBeTruthy()
    const sentAs = upload.mock.calls[0][4]
    upload.mockResolvedValue({ id: 'm1', url: '/api/media/m1' })
    reload()
    await waitFor(() => expect(workspace.attachments).toMatchObject([{ id: 'm1', url: '/api/media/m1' }]))
    expect(sentAs).toBeTruthy()
    expect(upload.mock.calls.every((call) => call[4] === sentAs)).toBe(true) // the server knows the same photo again
    await photosOpen()
    // the phone lets go of it a moment after the record has it
    await waitFor(() => expect(screen.queryByText(C.photoWaiting)).toBeNull())
  })

  it('a saved photo is read with the poster token and opens large; one that did not load offers no tap', async () => {
    photoStore()
    vi.spyOn(captureApi, 'uploadPhoto').mockResolvedValue({ id: 'm1', url: '/api/media/m1' })
    const read = vi.spyOn(captureApi, 'photo').mockResolvedValue(new Blob(['jpeg']))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:saved')
    render(<CaptureApp />)
    pick(await photosOpen())
    await waitFor(() => expect(workspace.attachments).toHaveLength(1))
    await waitFor(() => expect(screen.queryByText(C.photoWaiting)).toBeNull())
    expect(read).toHaveBeenCalledWith('posterTesttoken01', 'i1', 'm1', expect.any(AbortSignal))
    const thumb = screen.getByRole<HTMLButtonElement>('button', { name: appConfig.copy.preflight.attachmentsOpen })
    await waitFor(() => expect(thumb.disabled).toBe(false))
    fireEvent.click(thumb)
    expect(document.querySelector('.photo-view-img')?.getAttribute('src')).toBe('blob:saved')
    fireEvent.click(document.querySelector('.photo-view .ctx-x')!)
    fireEvent.error(thumb.querySelector('img')!)
    expect(thumb.disabled).toBe(true)
    read.mockRejectedValue(new CaptureError(404, ''))
    reload()
    await photosOpen()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: appConfig.copy.preflight.attachmentsOpen }).disabled).toBe(true)
  })

  it('a photo that is uploaded but not recorded stays in sight until its Beilage is saved', async () => {
    photoStore()
    vi.spyOn(captureApi, 'uploadPhoto').mockResolvedValue({ id: 'm1', url: '/api/media/m1' })
    render(<CaptureApp />)
    const input = await photosOpen()
    offline()
    pick(input)
    const again = await screen.findByText(C.retry)
    expect(screen.getByText(C.photoWaiting)).toBeTruthy()
    fireEvent.click(again)
    await waitFor(() => expect(workspace.attachments).toHaveLength(1))
    await waitFor(() => expect(screen.queryByText(C.photoWaiting)).toBeNull())
  })

  it('a tap that failed names itself on the list once its Einsatz has left the poster', async () => {
    render(<CaptureApp />)
    const tap = await screen.findByText(A.ortScene)
    offline()
    fireEvent.click(tap)
    await screen.findByText(C.retry)
    vi.mocked(captureApi.incidents).mockResolvedValue([])
    reload()
    expect((await screen.findByText(new RegExp(`^Wasser im Keller: .*${name}`))).tagName).toBe('LI')
    fireEvent.click(screen.getByRole('button', { name: C.lostDone }))
    reload()
    await screen.findByText(C.noIncidents)
    expect(screen.queryByText(C.lostHead)).toBeNull()
  })

  it('of several failed taps, one «Erneut versuchen» sends every one', async () => {
    vi.mocked(captureApi.roster).mockResolvedValue([{ id: 'p1', display_name: name }, { id: 'p2', display_name: 'Graf Simon' }])
    render(<CaptureApp />)
    for (const [n, who] of [name, 'Graf Simon'].entries()) {
      const tap = await screen.findByRole<HTMLButtonElement>('button', { name: `${A.ortScene} – ${who}` })
      await waitFor(() => expect(tap.disabled).toBe(false)) // one save at a time
      offline()
      fireEvent.click(tap)
      await waitFor(() => expect(loadFailed(sessionStorage, 'i1')).toHaveLength(n + 1))
    }
    reload()
    fireEvent.click(await screen.findByText(C.retry))
    await waitFor(() => expect(Object.keys(workspace.attendance ?? {}).sort()).toEqual(['p1', 'p2']))
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
  })

  it('a text the phone kept for an Einsatz no longer listed is shown until somebody says «Erledigt»', async () => {
    saveDraft(sessionStorage, 'zu-alt', 'summary', 'Küche gelöscht')
    vi.mocked(captureApi.incidents).mockResolvedValue([])
    render(<CaptureApp />)
    expect(await screen.findByText('Kurzbericht: Küche gelöscht')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: C.lostDone }))
    await waitFor(() => expect(screen.queryByText(C.lostHead)).toBeNull())
    expect(loadDraft(sessionStorage, 'zu-alt', 'summary')).toBeNull()
  })

  it('a typed text that is refused stays readable', async () => {
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(appConfig.copy.modes.rapport))
    vi.mocked(captureApi.workspace).mockRejectedValue(beyond())
    const field = screen.getByLabelText(C.kurzberichtHead)
    fireEvent.change(field, { target: { value: 'Keller ausgepumpt' } })
    fireEvent.blur(field)
    expect(await screen.findByText('Kurzbericht: Keller ausgepumpt')).toBeTruthy()
    // the list was read before the Einsatz left, so it still has the row
    fireEvent.click(screen.getByRole('button', { name: C.goneBack }))
    expect(await screen.findByText('Wasser im Keller: Kurzbericht: Keller ausgepumpt')).toBeTruthy()
  })

  it('an Organisation typed but not added is kept too, with its Einsatz', async () => {
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(appConfig.copy.modes.rapport))
    fireEvent.change(screen.getByLabelText(C.partnerAdd, { selector: 'input' }), { target: { value: 'Elektra' } })
    cleanup()
    vi.mocked(captureApi.incidents).mockResolvedValue([])
    render(<CaptureApp />)
    expect(await screen.findByText(`Wasser im Keller: ${C.partnerOrg}: Elektra`)).toBeTruthy()
  })

  it('a tap out of a search hands the field back, empty and focused, for the next name', async () => {
    render(<CaptureApp />)
    const search = await screen.findByPlaceholderText<HTMLInputElement>(C.searchName)
    fireEvent.change(search, { target: { value: name } })
    fireEvent.click(screen.getByText(A.ortScene))
    expect([search.value, document.activeElement]).toEqual(['', search])
    await screen.findAllByText(C.presentCount.replace('{n}', '1'))
    fireEvent.change(search, { target: { value: 'Gast Muster' } })
    fireEvent.click(screen.getByRole('button', { name: /Gast Muster/ }))
    expect([search.value, document.activeElement]).toEqual(['', search])
  })

  it('goes straight to the chosen place, expands without writing, and undoes a departure', async () => {
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(A.ortScene))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(name + '.*' + A.ortScene) }))
    const present = workspace.attendance
    expect(present).toMatchObject({ p1: { ort: 'scene', checkedInAt: alarm } })
    expect(captureApi.putWorkspace).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText(C.stateLeft))
    await screen.findByText(A.backAgain)
    expect(workspace.attendance).toMatchObject({ p1: { status: 'left' } })
    fireEvent.click(screen.getByRole('button', { name: A.undoTap }))
    await waitFor(() => expect(workspace.attendance).toEqual(present))
    expect(screen.queryByText(A.backAgain)).toBeNull()
  })

  it('can undo removal of the only guest without a roster', async () => {
    vi.mocked(captureApi.roster).mockResolvedValue([])
    workspace = { attendance: { guest: { status: 'present', checkedInAt: alarm, displayNameSnapshot: name } } }
    const before = workspace.attendance
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(name))
    fireEvent.click(screen.getByRole('button', { name: /aus der Anwesenheit entfernen/ }))
    fireEvent.click(await screen.findByRole('button', { name: C.removeAttendance }))
    await screen.findByText(C.emptyRoster)
    expect(workspace.attendance).toEqual({})
    fireEvent.click(screen.getByRole('button', { name: A.undoTap }))
    await screen.findByText(name)
    expect(workspace.attendance).toEqual(before)
  })

  it('refreshes a stale tap and leaves a tablet arrival untouched', async () => {
    render(<CaptureApp />)
    const station = await screen.findByText(A.ortStation)
    workspace = { attendance: { p1: { status: 'present', checkedInAt: alarm, displayNameSnapshot: name } } }
    fireEvent.click(station)
    await screen.findByText(C.attendanceChanged)
    expect(screen.getByText(A.ortScene)).toBeTruthy()
    expect(captureApi.putWorkspace).not.toHaveBeenCalled()
  })

  /** Apply the next write, then cut the connection before the phone receives its answer. */
  function loseReply() {
    const save = vi.mocked(captureApi.putWorkspace).getMockImplementation()
    if (!save) throw new Error('missing save stub')
    vi.mocked(captureApi.putWorkspace).mockImplementationOnce(async (...args) => {
      await save(...args)
      throw new TypeError('Failed to fetch')
    })
  }

  it('retains a lost removal across another save, then restores only the removed person', async () => {
    const from = '2026-09-20T16:45:00Z'
    const before = { p1: {
      status: 'present', checkedInAt: from, displayNameSnapshot: name, source: 'kp', note: 'Fahrer TLF',
      intervals: [{ from, to: '2026-09-20T17:15:00Z' }, { from: '2026-09-20T18:00:00Z' }],
    } }
    workspace = { attendance: before }
    vi.mocked(captureApi.roster).mockResolvedValue([{ id: 'p1', display_name: name }, { id: 'p2', display_name: 'Graf Simon' }])
    loseReply()
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(name))
    fireEvent.click(screen.getByRole('button', { name: /aus der Anwesenheit entfernen/ }))
    fireEvent.click(await screen.findByRole('button', { name: C.removeAttendance }))
    await screen.findByText(C.retry)
    fireEvent.click(screen.getByText(A.ortStation))
    await waitFor(() => expect(workspace.attendance).toMatchObject({ p2: { ort: 'station' } }))
    // An older API can return the workspace without answering the receipt question.
    vi.mocked(captureApi.workspace).mockResolvedValueOnce({ workspace, workspace_rev: 2 })
    fireEvent.click(screen.getByText(C.retry))
    await screen.findByText(C.saveFailed)
    expect(captureApi.putWorkspace).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByText(C.retry))
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    expect(captureApi.putWorkspace).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: A.undoTap }))
    await waitFor(() => expect(workspace.attendance).toMatchObject({ ...before, p2: { ort: 'station' } }))
    expect(captureApi.appendJournal).toHaveBeenCalledTimes(3)
  })

  it('a departure that never arrived is not sent once the same person was put in the Magazin', async () => {
    const entry = { status: 'present', checkedInAt: alarm, displayNameSnapshot: name, ort: 'scene', intervals: [{ from: alarm }] }
    workspace = { attendance: { p1: entry } }
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(name))
    for (const [n, label] of [C.stateLeft, A.ortStation].entries()) {
      vi.mocked(captureApi.putWorkspace).mockRejectedValueOnce(new CaptureError(500, ''))
      if (n) fireEvent.click(screen.getByText(name))
      fireEvent.click(await screen.findByRole('button', { name: `${label} – ${name}` }))
      await waitFor(() => expect(loadFailed(sessionStorage, 'i1')).toHaveLength(n + 1))
      await screen.findByText(C.retry)
    }
    fireEvent.click(screen.getByText(C.retry))
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    expect(workspace.attendance).toMatchObject({ p1: { status: 'present', ort: 'station', intervals: [{ from: alarm }] } })
    expect((workspace.attendance as Record<string, { intervals: unknown[] }>).p1.intervals).toHaveLength(1)
  })

  async function pickAndAwaitRetry() {
    fireEvent.click(screen.getByText(appConfig.copy.modes.rapport))
    fireEvent.click(screen.getByText(C.rueckName))
    fireEvent.click(await screen.findByText('Graf Simon'))
    return screen.findByText(C.retry)
  }

  it('recovers the role, check-in and remark after a lost reply, replacing the older undo', async () => {
    vi.mocked(captureApi.roster).mockResolvedValue([{ id: 'p1', display_name: name }, { id: 'p2', display_name: 'Graf Simon' }])
    render(<CaptureApp />)
    fireEvent.click(await screen.findByRole('button', { name: A.ortScene + ' – ' + name }))
    await waitFor(() => expect(captureApi.appendJournal).toHaveBeenCalledTimes(1))
    const first = workspace.attendance
    loseReply()
    fireEvent.click(await pickAndAwaitRetry())
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    expect(captureApi.putWorkspace).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(vi.mocked(captureApi.appendJournal).mock.calls[1]?.[2]).toHaveLength(3))
    fireEvent.click(screen.getByText(C.sectionPersonen))
    fireEvent.click(screen.getByRole('button', { name: A.undoTap }))
    await waitFor(() => expect(workspace.attendance).toEqual(first))
    expect(workspace.reportMeta).toEqual({})
  })

  it('never rechecks a person removed by another operator after the role was saved', async () => {
    vi.mocked(captureApi.roster).mockResolvedValue([{ id: 'p2', display_name: 'Graf Simon' }])
    render(<CaptureApp />)
    await screen.findByText(A.ortStation)
    loseReply()
    const retry = await pickAndAwaitRetry()
    expect(workspace.attendance).toHaveProperty('p2')
    workspace = { ...workspace, attendance: {} }
    vi.mocked(captureApi.workspace).mockResolvedValueOnce({ workspace, workspace_rev: 2, receipt: 'superseded' })
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    const sentId = vi.mocked(captureApi.putWorkspace).mock.calls[0][4]
    expect(sentId).toBeTruthy()
    expect(captureApi.workspace).toHaveBeenLastCalledWith('posterTesttoken01', 'i1', sentId)
    expect(captureApi.putWorkspace).toHaveBeenCalledTimes(1)
    expect(workspace.attendance).toEqual({})
  })

  it.each(['read', 'write'])('keeps a tablet removal when a role-only pick failed on the %s', async (stage) => {
    vi.mocked(captureApi.roster).mockResolvedValue([{ id: 'p2', display_name: 'Graf Simon' }])
    const entry = { status: 'present', checkedInAt: alarm, displayNameSnapshot: 'Graf Simon', note: 'Fahrer' }
    workspace = { attendance: { p2: entry } }
    render(<CaptureApp />)
    await screen.findByText('Graf Simon')
    const request = stage === 'read' ? vi.mocked(captureApi.workspace) : vi.mocked(captureApi.putWorkspace)
    request.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const retry = await pickAndAwaitRetry()
    workspace = { attendance: {} }
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    expect(captureApi.putWorkspace).toHaveBeenCalledTimes(stage === 'read' ? 0 : 1)
    expect(captureApi.appendJournal).not.toHaveBeenCalled()
    expect(workspace).toEqual({ attendance: {} })
  })

  it.each(['Ölspur', 'Wasser im Keller'])('«Rückgängig» on the message after a partner removed in «Wasser im Keller», tapped in «%s»', async (next) => {
    const [first] = await captureApi.incidents('t')
    vi.mocked(captureApi.incidents).mockResolvedValue([first, { ...first, id: 'i2', title: 'Ölspur' }])
    const polizei = { reportMeta: { partnerContacts: [{ org: 'Polizei' }] } }
    const stored: Record<string, Workspace> = { i1: polizei, i2: {} }
    vi.mocked(captureApi.workspace).mockImplementation(async (_t, id) => ({ workspace: stored[id], workspace_rev: 0, receipt: 'missing' }))
    vi.mocked(captureApi.putWorkspace).mockImplementation(async (_t, id, next) => {
      stored[id] = next
      return { workspace: next, workspace_rev: 1 }
    })
    const openRapport = async (title: string) => {
      fireEvent.click(await screen.findByText(title))
      fireEvent.click(await screen.findByText(appConfig.copy.modes.rapport))
    }
    render(<CaptureApp />)
    await openRapport('Wasser im Keller')
    fireEvent.click(screen.getByRole('button', { name: C.partnerRemove }))
    const undo = await screen.findByRole('button', { name: appConfig.copy.undo })
    fireEvent.click(screen.getByRole('button', { name: C.back }))
    await openRapport(next)
    fireEvent.click(undo.isConnected ? undo : screen.getByRole('button', { name: appConfig.copy.undo }))
    await waitFor(() => expect(stored.i1).toMatchObject(polizei))
    if (next === 'Wasser im Keller') { // opened again: the row is back on the page too
      await screen.findByDisplayValue('Polizei')
      return
    }
    // another Einsatz: its next partner is written beside its own, not beside the other's
    const add = screen.getByLabelText(C.partnerAdd, { selector: 'input' })
    fireEvent.change(add, { target: { value: 'Sanität' } })
    fireEvent.keyDown(add, { key: 'Enter' })
    await waitFor(() => expect(stored.i2).toMatchObject({ reportMeta: { partnerContacts: [{ org: 'Sanität' }] } }))
    expect(screen.queryByDisplayValue('Polizei')).toBeNull()
  })

  it('«Rückgängig» for material works although another save ran when its message came', async () => {
    workspace = { mittel: [{ id: 'm1', at: alarm, label: 'Tauchpumpe', unit: 'Stk', menge: 1 }] } as Workspace
    // the first write (the attendance tap) hangs, so everything on the page is made during a save
    const answers: (() => void)[] = []
    vi.mocked(captureApi.putWorkspace).mockImplementationOnce((_t, _id, next) => new Promise((done) => {
      answers.push(() => { done({ workspace: { ...workspace, attendance: next.attendance }, workspace_rev: 2 }) })
    }))
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(appConfig.copy.modes.rapport))
    fireEvent.click(screen.getByText(C.sectionPersonen))
    fireEvent.click(await screen.findByText(A.ortStation))
    await waitFor(() => expect(answers).toHaveLength(1))
    fireEvent.click(screen.getByText(C.sectionMaterial))
    fireEvent.click(within(screen.getByRole('group', { name: 'Tauchpumpe' })).getByRole('button', { name: appConfig.copy.stepper.less }))
    const undo = await screen.findByRole('button', { name: appConfig.copy.undo }, { timeout: 3000 })
    await act(async () => { answers[0]() })
    fireEvent.click(undo)
    const lines = () => deriveCurrentMittel((workspace.mittel ?? []) as MittelEntry[]).get(mittelKey({ label: 'Tauchpumpe', unit: 'Stk' }))?.menge
    await waitFor(() => expect(lines()).toBe(1), { timeout: 3000 })
  })

  it('an older answer that comes last does not take a newer count off the page', async () => {
    workspace = { mittel: [{ id: 'm1', at: alarm, label: 'Tauchpumpe', unit: 'Stk', menge: 1 }] } as Workspace
    const old = workspace
    let answer = () => {}
    vi.mocked(captureApi.putWorkspace)
      .mockImplementationOnce(() => new Promise((done) => { answer = () => done({ workspace: old, workspace_rev: 1 }) }))
      .mockImplementationOnce(async (_t, _id, next) => { workspace = next; return { workspace: next, workspace_rev: 2 } })
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(appConfig.copy.modes.rapport))
    fireEvent.click(screen.getByText(C.sectionPersonen))
    fireEvent.click(await screen.findByText(A.ortStation))
    await waitFor(() => expect(captureApi.putWorkspace).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByText(C.sectionMaterial))
    const pump = () => screen.getByRole('group', { name: 'Tauchpumpe' })
    fireEvent.click(within(pump()).getByRole('button', { name: appConfig.copy.stepper.more }))
    await waitFor(() => expect(captureApi.putWorkspace).toHaveBeenCalledTimes(2), { timeout: 3000 })
    const shown = pump().textContent
    await act(async () => { answer() })
    expect(pump().textContent).toBe(shown)
  })

  it('keeps «nicht gespeichert» for a Kurzbericht while other saves succeed, and one tap sends it', async () => {
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(appConfig.copy.modes.rapport))
    const text = screen.getByLabelText(C.kurzberichtHead)
    fireEvent.change(text, { target: { value: 'Keller ausgepumpt' } })
    vi.mocked(captureApi.workspace).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.blur(text)
    await screen.findByText(C.retry)
    fireEvent.click(screen.getByText(C.sectionPersonen))
    fireEvent.click(await screen.findByText(A.ortStation))
    await waitFor(() => expect(workspace.attendance).toHaveProperty('p1'))
    await screen.findByText(C.retry)
    // the PDF carries the text that stood in the field at the tap, saved meanwhile or not
    vi.spyOn(captureApi, 'journal').mockResolvedValue({ entries: [], latest_seq: 0 })
    fireEvent.click(screen.getByText(C.abschlussHead))
    fireEvent.click(screen.getByRole('button', { name: C.rapportPdf }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: C.rapportPdf }))
    fireEvent.click(screen.getByText(C.retry))
    await waitFor(() => expect(workspace.reportMeta).toMatchObject({ summary: 'Keller ausgepumpt' }))
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    expect(keptDrafts(sessionStorage, () => true)).toEqual([]) // no draft left to come back over a later edit
    pdf.ready()
    await waitFor(() => expect(pdf.download).toHaveBeenCalledWith(
      expect.objectContaining({ draft: expect.objectContaining({ meta: expect.objectContaining({ summary: 'Keller ausgepumpt' }) }) }),
    ))
  })

  // PDF and Stationsdruck take the same arguments; the poster itself never shows the alarm text
  it('its Rapport carries no alarm text, also when the workspace has one', async () => {
    workspace = { reportMeta: { alarmText: 'Rauch im 2. OG', summary: 'Keller voll' } }
    vi.spyOn(captureApi, 'journal').mockResolvedValue({ entries: [], latest_seq: 0 })
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(C.abschlussHead))
    fireEvent.click(screen.getByRole('button', { name: C.rapportPdf }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: C.rapportPdf }))
    pdf.download.mockClear()
    pdf.ready()
    await waitFor(() => expect(pdf.download).toHaveBeenCalledWith(
      expect.objectContaining({ draft: expect.objectContaining({ meta: expect.objectContaining({ summary: 'Keller voll', alarmText: undefined }) }) }),
    ))
  })

  it('a Rapport made without its Verlauf says so', async () => {
    vi.spyOn(captureApi, 'journal').mockRejectedValue(new TypeError('Failed to fetch'))
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(C.abschlussHead))
    fireEvent.click(screen.getByRole('button', { name: C.rapportPdf }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: C.rapportPdf }))
    expect(await screen.findByText(C.reportNoJournal)).toBeTruthy()
    pdf.ready()
  })

  /** «Angaben» open: `type` leaves a text in a field, `during` runs steps while an earlier save hangs,
   *  then lets that save go on – the test waits for the end it expects */
  const openAngaben = async () => {
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(appConfig.copy.modes.rapport))
    const type = (label: string, value: string) => {
      const field = screen.getByLabelText(label)
      fireEvent.change(field, { target: { value } })
      fireEvent.blur(field)
    }
    const during = async (first: () => void, ...later: (() => void | Promise<void>)[]) => {
      const read = vi.mocked(captureApi.workspace).getMockImplementation()
      if (!read) throw new Error('missing read stub')
      let answer = () => {}
      vi.mocked(captureApi.workspace).mockImplementationOnce((...args) => new Promise((done) => { answer = () => { void read(...args).then(done) } }))
      const reads = vi.mocked(captureApi.workspace).mock.calls.length
      first()
      await waitFor(() => expect(captureApi.workspace).toHaveBeenCalledTimes(reads + 1))
      for (const step of later) {
        await step()
        await new Promise((done) => setTimeout(done, 20)) // time to overtake, if it could
      }
      answer()
    }
    return { type, during }
  }

  it('a Kurzbericht typed while the retry of the old one runs is the one that stays', async () => {
    const { type, during } = await openAngaben()
    vi.mocked(captureApi.workspace).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    type(C.kurzberichtHead, 'Keller voll')
    const retry = await screen.findByText<HTMLButtonElement>(C.retry)
    await during(
      () => { fireEvent.click(retry) },
      () => waitFor(() => expect(retry.disabled).toBe(true)), // one attempt at a time
      () => { type(C.kurzberichtHead, 'Keller ausgepumpt') },
    )
    await waitFor(() => expect(captureApi.putWorkspace).toHaveBeenCalledTimes(2)) // the old text, then the new one
    await screen.findByText(C.autoSave)
    expect(workspace.reportMeta).toMatchObject({ summary: 'Keller ausgepumpt' })
    expect(screen.queryByText(C.retry)).toBeNull()
  })

  it('a retry leaves the draft of a text that is still being typed', async () => {
    const { type, during } = await openAngaben()
    vi.mocked(captureApi.workspace).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    type(C.kurzberichtHead, 'Keller voll')
    const retry = await screen.findByText(C.retry)
    await during(
      () => { fireEvent.click(retry) },
      () => {
        // the field saves by itself 1 s after the last key: on a slow machine that is within this test
        vi.mocked(captureApi.workspace).mockImplementation(() => new Promise(() => {}))
        fireEvent.change(screen.getByLabelText(C.kurzberichtHead), { target: { value: 'Keller ausgepumpt' } })
      },
    )
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull()) // the retry is through
    expect(workspace.reportMeta).toMatchObject({ summary: 'Keller voll' })
    expect(loadDraft(sessionStorage, 'i1', 'summary')).toBe('Keller ausgepumpt')
  })

  it('a Kurzbericht emptied while another field is being saved is emptied on the server too', async () => {
    workspace = { reportMeta: { summary: 'Keller voll' } }
    const { type, during } = await openAngaben()
    await during(() => { type(C.kontaktpersonTelefon, '061 000 00 00') }, () => { type(C.kurzberichtHead, '') })
    await waitFor(() => expect(captureApi.putWorkspace).toHaveBeenCalledTimes(2)) // the number, then the emptied text
    await screen.findByText(C.autoSave)
    expect(workspace.reportMeta).toEqual({ kontaktpersonTelefon: '061 000 00 00' })
  })

  it('jumps from Abschluss to the missing field inside Rapport', async () => {
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(C.abschlussHead))
    fireEvent.click(screen.getByText(C.kurzberichtHead))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(C.kurzberichtHead)))
  })

  it('a jump to a list opens its page and scrolls nothing, a jump to a field rings that field', async () => {
    const scrolled = vi.mocked(HTMLElement.prototype.scrollIntoView)
    vi.mocked(captureApi.workspace).mockResolvedValue({ workspace: { attendance: {} } as Workspace, workspace_rev: 1 })
    render(<CaptureApp />)
    const frames = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done)) })
    fireEvent.click(await screen.findByText(C.abschlussHead))
    fireEvent.click(screen.getByRole('button', { name: fillTemplate(C.missingGo, { step: appConfig.copy.abschluss.steps.anwesenheit }) }))
    await frames()
    expect(screen.getByRole('heading', { name: C.sectionPersonen })).toBeTruthy()
    expect(scrolled).not.toHaveBeenCalled()
    expect(document.querySelector('.cv-flash')).toBeNull()
    fireEvent.click(screen.getByText(C.abschlussHead))
    fireEvent.click(screen.getByText(C.kurzberichtHead))
    await frames()
    expect(document.querySelector('.cv-flash')?.getAttribute('data-step')).toBe('kurzbericht')
  })

  it('«Entfällt» answers the Kontaktperson and the Rückmeldung, and «Ändern» opens them again', async () => {
    const P = appConfig.copy.preflight
    const put = vi.mocked(captureApi.putWorkspace)
    const saved = () => (put.mock.calls[put.mock.calls.length - 1]?.[2] as Workspace | undefined)?.reportMeta
    render(<CaptureApp />)
    const tab = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}, `) })
    await screen.findByText(C.abschlussHead)
    fireEvent.click(tab(appConfig.copy.modes.rapport))
    fireEvent.click(screen.getByRole('button', { name: P.entfaellt }))
    fireEvent.click(await screen.findByRole('button', { name: P.entfaelltUndo }))
    expect(await screen.findByLabelText(C.kontaktperson)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: P.entfaellt }))
    await waitFor(() => expect(saved()).toMatchObject({ kontaktpersonNone: true }))
    fireEvent.click(tab(C.abschlussHead))
    fireEvent.click(await screen.findByRole('button', { name: P.entfaellt }))
    await waitFor(() => expect(saved()).toMatchObject({ kontaktpersonNone: true, rueckmeldungNone: true }))
    await waitFor(() => expect(tab(C.abschlussHead).getAttribute('aria-label')).toMatch(/, 1 offen$/)) // the Einsatzende
  })

  it('each destination says what it still misses, and every part of the Rapport stands open', async () => {
    vi.mocked(captureApi.workspace).mockResolvedValue({
      workspace: { attendance: {}, reportMeta: { einsatzleiter: 'Muster Petra', summary: 'Gelöscht.' } } as Workspace, workspace_rev: 1,
    })
    render(<CaptureApp />)
    const tab = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}, `) })
    await screen.findByText(C.abschlussHead)
    const state = (name: string) => tab(name).getAttribute('aria-label')
    expect(state(C.sectionPersonen)).toBe(`${C.sectionPersonen}, ${C.stateNothing}`)
    expect(state(appConfig.copy.modes.rapport)).toMatch(/, 1 offen$/) // the Kontaktperson
    expect(state(C.abschlussHead)).toMatch(/, 2 offen$/) // Einsatzende and Rückmeldung
    fireEvent.click(tab(appConfig.copy.modes.rapport))
    expect(screen.getByRole('textbox', { name: C.kurzberichtHead })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: C.partnerAdd })).toBeTruthy()
    expect(screen.getByText(C.beilagenAdd)).toBeTruthy()
    expect(screen.getAllByText(C.open).map((tag) => tag.parentElement?.textContent)).toEqual([`${C.kontaktperson}${C.open}`])
  })
})
