import { describe, it, expect } from 'vitest'
import { linkShowsMeldung, NEWER_BUILD_MELDUNG_ID, rankMeldungen, type Meldung, type MeldungKind, type MeldungTone } from './meldungen'

// The order is the ONE guarantee the strip still makes: since 23.08. every pending message is a
// visible row, so nothing can be hidden — but a tier-1/2 message must stand at the top, above
// anything that would go away by itself.

const TONE: Record<MeldungKind, MeldungTone> = {
  notfall: 'alarm', atemschutz: 'alarm', alarm: 'alarm', lifecycle: 'info', storage: 'alarm', refused: 'warn', handover: 'info', safety: 'warn', watch: 'info', reminder: 'warn', wind: 'warn', gps: 'warn', review: 'info', workspace: 'warn', media: 'warn', closed: 'calm', tabLock: 'info', symbols: 'warn', basemap: 'warn', session: 'warn', update: 'calm', install: 'calm',
}
const m = (kind: MeldungKind, id: string = kind): Meldung => ({ id, kind, tone: TONE[kind], icon: 'bell', title: kind })

describe('rankMeldungen', () => {
  it('has nothing to order when nothing is pending — the strip pays 0px on a quiet Einsatz', () => {
    expect(rankMeldungen([])).toEqual([])
  })

  it('ranks by class, not by arrival — «Update bereit» never stands above a due Wiedervorlage', () => {
    const rows = rankMeldungen([m('update'), m('install'), m('reminder')])
    expect(rows.map((r) => r.kind)).toEqual(['reminder', 'update', 'install'])
  })

  it('orders every kind, so the strip reads best-first from the top down', () => {
    const all: MeldungKind[] = ['install', 'update', 'session', 'basemap', 'symbols', 'tabLock', 'closed', 'media', 'workspace', 'review', 'gps', 'wind', 'reminder', 'watch', 'safety', 'handover', 'refused', 'storage', 'lifecycle', 'alarm', 'atemschutz', 'notfall']
    expect(rankMeldungen(all.map((k) => m(k))).map((r) => r.kind))
      .toEqual(['notfall', 'atemschutz', 'alarm', 'lifecycle', 'storage', 'refused', 'handover', 'safety', 'watch', 'reminder', 'wind', 'gps', 'review', 'workspace', 'media', 'closed', 'tabLock', 'symbols', 'basemap', 'session', 'update', 'install'])
  })

  it('keeps arrival order inside one class — two paused GPS connections stay in the order they came', () => {
    expect(rankMeldungen([m('gps', 'gps:a'), m('gps', 'gps:b')]).map((r) => r.id)).toEqual(['gps:a', 'gps:b'])
  })

  it('puts rank 1–3 first whatever else is pending', () => {
    const noise: MeldungKind[] = ['gps', 'review', 'tabLock', 'update', 'install']
    for (const urgent of ['atemschutz', 'alarm', 'reminder'] as const) {
      expect(rankMeldungen([...noise.map((k) => m(k)), m(urgent)])[0].kind).toBe(urgent)
    }
  })

  // ⚠️ The one ordering that is a safety statement, not a preference: the Atemschutz alarm is the
  // only message here about a person who can die, and the tone that comes with it must not point
  // at the row UNDER an untaken dispatch.
  it('stands the Atemschutz alarm above a waiting dispatch', () => {
    expect(rankMeldungen([m('alarm'), m('atemschutz')]).map((r) => r.kind)).toEqual(['atemschutz', 'alarm'])
  })

  // …and above that alarm, the Atemschutznotfall (F1, 08.10.2026): a person said a crew is in
  // distress — it stands at the very top, whatever else is pending and whenever it arrived
  it('stands the Notfall above every other row, the Atemschutz alarm and a dispatch included', () => {
    const rest: MeldungKind[] = ['atemschutz', 'alarm', 'lifecycle', 'reminder', 'update']
    expect(rankMeldungen([...rest.map((k) => m(k)), m('notfall')])[0].kind).toBe('notfall')
    expect(rankMeldungen([m('notfall'), ...rest.map((k) => m(k))])[0].kind).toBe('notfall')
  })

  // S1 (20.10.2026): «Speicher voll» is the one state that loses work — right after the
  // lifecycle row, above the Einsatz's own rows, but never above a person in distress
  it('stands «Speicher voll» under the Atemschutz rows and above a due Wiedervorlage', () => {
    expect(rankMeldungen([m('reminder'), m('storage'), m('atemschutz'), m('notfall')]).map((r) => r.kind))
      .toEqual(['notfall', 'atemschutz', 'storage', 'reminder'])
  })

  it('does not mutate what the publishers handed it', () => {
    const given = [m('update'), m('alarm')]
    rankMeldungen(given)
    expect(given.map((g) => g.kind)).toEqual(['update', 'alarm'])
  })
})

// sweep 30.10.2026 #23 (owner picked «No toasts, keep blockers»)
describe('linkShowsMeldung — the Atemschutz-Link keeps only what blocks work', () => {
  it('lets through the blockers, the alarms, a refusal, the handover question and the missing Sicherungstrupp – nothing else', () => {
    const shown = (Object.keys(TONE) as MeldungKind[]).filter((k) => linkShowsMeldung(m(k)))
    expect(shown.sort()).toEqual(['atemschutz', 'handover', 'lifecycle', 'notfall', 'refused', 'safety', 'session', 'tabLock'])
  })
  it('of the workspace rows, only «Neuere App-Version nötig»', () => {
    expect(linkShowsMeldung(m('workspace', NEWER_BUILD_MELDUNG_ID))).toBe(true)
    expect(linkShowsMeldung(m('workspace', 'workspace:dropped'))).toBe(false)
  })
})
