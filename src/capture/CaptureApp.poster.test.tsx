// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import CaptureApp from './CaptureApp'
import type { Workspace } from '../lib/incidents'
import * as printRelay from '../lib/printRelay'
import { captureApi } from '../lib/captureClient'
import { appConfig } from '../config/appConfig'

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
  afterEach(() => {
    cleanup()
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

describe('CaptureApp · direct attendance and the missing fields', () => {
  const C = appConfig.copy.capture
  const A = appConfig.copy.anwesenheit
  const name = 'Bach Lea'
  const alarm = new Date(Date.now() - 60_000).toISOString()
  let workspace: Workspace
  beforeEach(() => {
    window.history.pushState({}, '', '/e/posterTesttoken01')
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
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
    let lastOp: string | undefined
    vi.spyOn(captureApi, 'workspace').mockImplementation(async (_token, _id, op) => ({
      workspace, workspace_rev: 0, receipt: op && lastOp === op ? 'current' : 'missing',
    }))
    vi.spyOn(captureApi, 'putWorkspace').mockImplementation(async (_token, _id, next, _rev, op) => {
      lastOp = op
      workspace = next
      return { workspace, workspace_rev: 1 }
    })
    vi.spyOn(captureApi, 'appendJournal').mockResolvedValue({ latest_seq: 1 })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.pushState({}, '', '/')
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

  it('recovers the exact undo on retry if the removal landed but the reply was lost', async () => {
    const from = '2026-09-20T16:45:00Z'
    workspace = { attendance: { p1: {
      status: 'present', checkedInAt: from, displayNameSnapshot: name, source: 'kp', note: 'Fahrer TLF',
      intervals: [{ from, to: '2026-09-20T17:15:00Z' }, { from: '2026-09-20T18:00:00Z' }],
    } } }
    const before = workspace.attendance
    const save = vi.mocked(captureApi.putWorkspace).getMockImplementation()
    if (!save) throw new Error('missing save stub')
    vi.mocked(captureApi.putWorkspace).mockImplementationOnce(async (...args) => {
      await save(...args)
      throw new TypeError('Failed to fetch')
    })
    render(<CaptureApp />)
    fireEvent.click(await screen.findByText(name))
    fireEvent.click(screen.getByRole('button', { name: /aus der Anwesenheit entfernen/ }))
    fireEvent.click(await screen.findByRole('button', { name: C.removeAttendance }))
    fireEvent.click(await screen.findByRole('button', { name: C.retry }))
    await waitFor(() => expect(screen.queryByText(C.retry)).toBeNull())
    expect(workspace.attendance).toEqual({})
    expect(captureApi.putWorkspace).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: A.undoTap }))
    await waitFor(() => expect(workspace.attendance).toEqual(before))
    expect(captureApi.appendJournal).toHaveBeenCalledTimes(2)
  })

  it('jumps from Abschluss to the missing field inside Rapport', async () => {
    const scroll = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
    try {
      render(<CaptureApp />)
      fireEvent.click(await screen.findByText(C.abschlussHead))
      fireEvent.click(screen.getByText(C.kurzberichtHead))
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(C.kurzberichtHead)))
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })
})
