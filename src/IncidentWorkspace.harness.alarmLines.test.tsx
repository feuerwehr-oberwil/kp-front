// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import type { MittelEntry } from './types'
import { AUTH, SYM, key, meta, mode, rec, registerHarnessHooks, settle, truck, workspaceTree } from './IncidentWorkspace.harness.setup'
import { WorkspaceSync } from './lib/api/workspaceSync'
import type { Saved } from './lib/workspace'

/*
 * The workspace harness (shared setup: IncidentWorkspace.harness.setup.tsx) — the Atemschutz alarm
 * lines the Verlauf holds OPEN reach the alarm engine (IncidentWorkspace · alarmLog `journal`), so
 * a reloaded device still writes the end of an alarm an earlier session opened
 * (useAtemschutzAlarm · recoverLines).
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

describe('an alarm line the Verlauf holds open, after a reload', () => {
  it('the first Funkkontakt writes its end row – exactly one', async () => {
    const longAgo = new Date(Date.now() - 60 * 60_000).toISOString()
    const crew = { id: 'tr-o', name: 'Tst Otto', status: 'aktiv', entryPressureBar: 300, entryTime: longAgo, lastContactTime: longAgo }
    // the session before the reload wrote the opening row of this turnus, then the page went
    const opened = { id: `azal-tr-o-${longAgo}`, t: '', at: new Date(Date.now() - 50 * 60_000).toISOString(),
      icon: 'warn', text: 'Atemschutz-Alarm: Trupp Tst Otto – überfällig', kind: 'team', subjectId: 'tr-o' }
    const posted: { id: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/journal') && (init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ entries: [{ seq: 1, row: opened }], latest_seq: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/journal') && init?.method === 'POST') {
        posted.push(...(JSON.parse(String(init.body)) as { entries: { id: string }[] }).entries)
        return new Response(JSON.stringify({ entries: [], latest_seq: 1 }), { status: 201, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
    }))
    const m = meta()
    render(workspaceTree(m, { sync: new WorkspaceSync(m.id), workspace: { entities: [truck], trupps: [crew] } as unknown as Saved }).tree)
    await settle(60); await settle(1_100)
    key('a'); await settle()
    expect(mode()).toBe('atemschutz')
    fireEvent.click(screen.getAllByRole('button', { name: /Kontakt/ })[0])
    await settle(1_100); await settle(2_600) // the engine's next evaluation, then the outbox's round
    expect(posted.filter((r) => r.id === `azcl-tr-o-${longAgo}`)).toHaveLength(1)
    // the engine found the alarm on mount – it watched no crossing, so it opens no second line
    expect(posted.filter((r) => r.id.startsWith('azal-'))).toEqual([])
  }, 15_000)
})
