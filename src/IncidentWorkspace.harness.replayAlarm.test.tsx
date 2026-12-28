// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import type { MittelEntry } from './types'
import { AUTH, SYM, rec, meta, mode, registerHarnessHooks, settle, truck, workspaceTree, type WsProps } from './IncidentWorkspace.harness.setup'
import { Meldeleiste } from './components/Meldeleiste'
import { WorkspaceSync } from './lib/api/workspaceSync'
import type { IncidentMeta } from './lib/api/incidents'
import type { Saved } from './lib/workspace'
import { appConfig } from './config/appConfig'

/*
 * The workspace harness (shared setup: IncidentWorkspace.harness.setup.tsx) — the Atemschutz alarm
 * across a REPLAY (full sweep 03.12.2026): the crews of a running Einsatz are still inside while
 * this device replays it, so the alarm stays on the LIVE Trupps, says «Jetzt», and «Zum Trupp»
 * leaves the replay for the live board. A closed Einsatz's replay stays silent.
 */

vi.mock('./lib/auth', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./lib/auth')>()
  const logout = () => Promise.resolve()
  // one stable value per role, so a render never hands the workspace a «new» user
  const valueOf = (role: typeof AUTH.role) => ({
    user: { id: 'u1', username: 'fu', display_name: 'FU Test', role, color: null, last_login: null },
    loading: false, probeUnreachable: false, sessionExpired: false, login: () => Promise.resolve(), logout,
  })
  const values = { editor: valueOf('editor'), el: valueOf('el'), viewer: valueOf('viewer') }
  return { ...mod, useAuth: () => values[AUTH.role] }
})
vi.mock('./lib/useSymbols', async (importOriginal) => ({ ...(await importOriginal<typeof import('./lib/useSymbols')>()), useSymbols: () => SYM }))
vi.mock('./components/MapView', () => ({
  MapView: (p: Record<string, unknown>) => { rec.map.push(p); return <div data-testid="mapview" /> },
}))
vi.mock('./components/Whiteboard', async () => {
  const { useBoardDoc } = await vi.importActual<typeof import('./components/useBoardDoc')>('./components/useBoardDoc')
  type P = Omit<Parameters<typeof useBoardDoc>[0], 'selId' | 'setSelId' | 'editId' | 'setEditId'> & { keysRef?: { current: unknown }; fitRef?: { current: unknown } }
  function FakeBoard(p: P) {
    rec.board.push(p as unknown as Record<string, unknown>)
    const [selId, setSelId] = useState<string | null>(null)
    const [editId, setEditId] = useState<string | null>(null)
    const doc = useBoardDoc({ ...p, selId, setSelId, editId, setEditId })
    rec.boardDoc = doc as unknown as { commit: (next: unknown[]) => void }
    if (p.keysRef) p.keysRef.current = rec.planKeys
    if (p.fitRef) p.fitRef.current = rec.planFit
    return <div data-testid="whiteboard" />
  }
  return { Whiteboard: FakeBoard }
})
// the Mittel surface as a prop recorder: the entries it is handed, and its save door
vi.mock('./components/MittelView', () => ({
  MittelView: (p: Record<string, unknown> & { entries: MittelEntry[] }) => {
    rec.mittel.push(p)
    return <ul data-testid="mittel">{p.entries.map((e) => <li key={e.id}>{e.label}</li>)}</ul>
  },
}))
// the Rapport's own chunk, prefetched on idle — not part of any contract here
// …recording its props: `events` is the Verlauf as the workspace holds it, which is how (e) reads
// the rows an act wrote without mounting the Verlauf drawer
vi.mock('./components/ReportPreflight', () => ({
  ReportPreflight: (p: { events: { text?: string }[] }) => { rec.report = p; return null },
  requestReportStep: () => {},
}))
vi.mock('./lib/ui', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./lib/ui')>()
  return { ...mod, confirmDialog: () => { rec.confirms++; return Promise.resolve(rec.answers.length ? rec.answers.shift()! : rec.answer) } }
})
// a surface that crashes is caught by its SurfaceBoundary, remounted, and the assertions would run
// against the fresh tree and pass — so every boundary report is recorded and fails the test
vi.mock('./lib/reportError', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/reportError')>()),
  reportClientError: (err: unknown, ctx: { kind?: string; surface?: string } = {}) => {
    rec.reported.push(`${ctx.kind ?? '?'}${ctx.surface ? `(${ctx.surface})` : ''}: ${err instanceof Error ? err.message : String(err)}`)
  },
}))
vi.mock('./lib/mediaQueue', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./lib/mediaQueue')>()
  return { ...mod, flushMediaQueue: async (...a: Parameters<typeof mod.flushMediaQueue>) => { rec.order.push('flush'); return mod.flushMediaQueue(...a) } }
})

registerHarnessHooks()

describe('the Atemschutz alarm during a replay', () => {
  const longAgo = () => new Date(Date.now() - 60 * 60_000).toISOString()
  const overdue = () => ({ id: 'tr-o', name: 'Tst Otto', status: 'aktiv', entryPressureBar: 300, entryTime: longAgo(), lastContactTime: longAgo() })
  const rows = () => [...document.querySelectorAll('.ml-row')].map((r) => r.querySelector('.ml-title')?.textContent ?? '')
  const replayBar = () => screen.queryByRole('region', { name: appConfig.copy.replay.region })
  /** mount on the Karte with one overdue Trupp inside, open the Verlauf and start the replay —
   *  then forget the tone so far and let the 1 Hz alarm tick run once IN the replay. Only the
   *  intervals are held and moved by hand: the real second was more than half of each test, and on
   *  a busy machine the rest already needs most of the 5 s a test may take. */
  const replaying = async (m: IncidentMeta, tone: { mockClear: () => void }, over: Partial<WsProps> = {}, trupps = [overdue()]) => {
    // two Verlauf rows an hour apart: the Verlauf's time strip — where «Wiedergabe starten»
    // stands — needs a span to draw
    const rows = [Date.now() - 60 * 60_000, Date.now() - 5 * 60_000].map((at, i) => (
      { seq: i + 1, row: { id: `r${i}`, t: '', at: new Date(at).toISOString(), icon: 'note', text: `Eintrag ${i}`, kind: 'journal' } }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/journal') && (init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ entries: rows, latest_seq: rows.length }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
    }))
    const ws = { entities: [truck], trupps } as unknown as Saved
    const sync = new WorkspaceSync(m.id)
    const tree = (more: Partial<WsProps> = {}) => <><Meldeleiste />{workspaceTree(m, { sync, workspace: ws, ...over, ...more }).tree}</>
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { rerender } = render(tree())
    await settle(60)
    fireEvent.click(document.querySelector('button.tb-act[aria-expanded]')!)
    fireEvent.click(await screen.findByRole('button', { name: appConfig.copy.journal.replay }, { timeout: 10_000 }))
    await waitFor(() => expect(replayBar()).toBeTruthy())
    tone.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    /** the same workspace with other props — e.g. covered by Karte & Objekte */
    return (over: Partial<WsProps>) => rerender(tree(over))
  }

  it('a running Einsatz: the alarm rings on the live Trupp, its row says «Jetzt», «Zum Trupp» leaves the replay first', async () => {
    const { Alarm } = await import('./lib/alarm')
    const tone = vi.spyOn(Alarm.prototype, 'set')
    await replaying(meta(), tone)
    expect(tone).toHaveBeenLastCalledWith(2)
    expect(rows()).toContain(`${appConfig.copy.atemschutz.alarmRowNow} · Atemschutz überfällig – Tst Otto`)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.atemschutz.alarmRowGo }))
    await settle(60)
    expect(replayBar()).toBeNull()
    expect(mode()).toBe('atemschutz')
    tone.mockRestore()
  })

  // The TopBar chip is the same live alarm. Its tap leaves the replay too, and on a REPLAYED board
  // it does not step aside: that board shows the past's Trupps, not this alarm.
  it('the TopBar chip: shown on the replayed board, its tap leaves the replay for the live board', async () => {
    const { Alarm } = await import('./lib/alarm')
    const tone = vi.spyOn(Alarm.prototype, 'set')
    await replaying(meta(), tone)
    // «Zum Trupp» takes the row down (this device has seen it) and lands on the live board…
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.atemschutz.alarmRowGo }))
    await settle(60)
    // …from where a second replay starts on the Trupps board, now the replayed one
    fireEvent.click(document.querySelector('button.tb-act[aria-expanded]')!)
    fireEvent.click(await screen.findByRole('button', { name: appConfig.copy.journal.replay }, { timeout: 10_000 }))
    await waitFor(() => expect(replayBar()).toBeTruthy())
    expect(mode()).toBe('atemschutz')
    const chip = () => document.querySelector<HTMLButtonElement>('button.tb-az')
    await waitFor(() => expect(chip()).toBeTruthy())
    fireEvent.click(chip()!)
    await settle(60)
    expect(replayBar()).toBeNull()
    expect(mode()).toBe('atemschutz')
    tone.mockRestore()
  })

  // A tapped alarm notification while Karte & Objekte (or Objektbesuche) covers the replay: it
  // leaves the replay AND brings the Einsatz back in front, or the tap looks dead.
  it('a notification tap on a covered replay leaves the replay and brings the Einsatz in front', async () => {
    const { Alarm } = await import('./lib/alarm')
    const tone = vi.spyOn(Alarm.prototype, 'set')
    let onSwMessage: ((e: MessageEvent) => void) | undefined
    const nav = navigator as unknown as { serviceWorker?: unknown }
    nav.serviceWorker = {
      addEventListener: (type: string, h: (e: MessageEvent) => void) => { if (type === 'message') onSwMessage = h },
      removeEventListener: () => {},
    }
    try {
      const withProps = await replaying(meta(), tone)
      const onUncover = vi.fn()
      withProps({ covered: true, onUncover })
      await settle(60)
      act(() => onSwMessage!(new MessageEvent('message', { data: { type: 'kp-notification-click', target: 'atemschutz:tr-o' } })))
      await settle(60)
      expect(onUncover).toHaveBeenCalledOnce()
      withProps({ covered: false, onUncover })
      await settle(60)
      expect(replayBar()).toBeNull()
      expect(mode()).toBe('atemschutz')
    } finally {
      delete nav.serviceWorker
      tone.mockRestore()
    }
  })

  // ANOTHER live Ernstfall's alarm (lib/foreignAlarm) is as loud during a replay as outside one:
  // this device replays an Übung, so it is not working a live Ernstfall and gets the full alarm
  it('another live Ernstfall\'s alarm rings and stands in the strip during the replay', async () => {
    const { Alarm } = await import('./lib/alarm')
    // the level each tone stands at NOW: the foreign one rang from the mount on, before the replay
    const levels = new Map<InstanceType<typeof Alarm>, number>()
    const set = Alarm.prototype.set
    const tone = vi.spyOn(Alarm.prototype, 'set').mockImplementation(function (this: InstanceType<typeof Alarm>, level: number) {
      levels.set(this, level)
      set.call(this, level)
    })
    const here = meta()
    const other: IncidentMeta = { ...meta(), title: 'Brand Dorf', is_exercise: false, atemschutz_due: [{ id: 'tr-x', name: 'Tst Xaver', reason: 'contact' }] }
    await replaying(here, tone, { incidents: [here, other] }, [])
    expect(replayBar()).toBeTruthy()
    expect([...levels.values()]).toContain(2)
    expect(rows().some((t) => t.startsWith('Brand Dorf · ') && t.includes('Tst Xaver'))).toBe(true)
    tone.mockRestore()
  })

  it('a closed Einsatz: its replay stays silent', async () => {
    const { Alarm } = await import('./lib/alarm')
    const tone = vi.spyOn(Alarm.prototype, 'set')
    await replaying({ ...meta(), is_archived: true, closed_at: new Date().toISOString() }, tone)
    expect(tone).not.toHaveBeenCalledWith(2)
    expect(rows().some((t) => t.includes('Tst Otto'))).toBe(false)
    tone.mockRestore()
  })
})
