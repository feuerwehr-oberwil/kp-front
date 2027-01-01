// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { IncomingAlarmBanner, ReviewBanner } from './Banners'
import { Meldeleiste } from '../Meldeleiste'
import { appConfig } from '../../config/appConfig'
import { fmtWhen } from '../../lib/format'
import type { DiveraAlarm, IncidentMeta } from '../../lib/incidents'

// A dispatch that arrives while a hand-made Einsatz is open is the one case where taking it is
// the wrong tap: the Übung has no alarm behind it, so nothing routes times into its Zeiten
// until this alarm is attached — and a take would open a second Einsatz beside the one the
// crew is standing in. The row says so by which button is filled, and by reading order.

const alarm: DiveraAlarm = {
  divera_id: 36591264,
  title: 'Brandmeldeanlage',
  address: 'Bachweg 1, Musterdorf',
  received_at: new Date().toISOString(),
} as DiveraAlarm

const ix = appConfig.copy.intake

const labels = (attachFirst: boolean, canAttach = true) => {
  render(
    <>
      <IncomingAlarmBanner
        alarms={[alarm]} dismissed={new Set()} onDismiss={() => {}} taking={null} attachFirst={attachFirst}
        onTake={() => {}} onAttach={canAttach ? () => {} : undefined}
      />
      <Meldeleiste />
    </>,
  )
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('.ml-act button'))
  return {
    order: buttons.map((b) => b.textContent?.trim()),
    primary: buttons.find((b) => b.classList.contains('primary') || b.classList.contains('go'))?.textContent?.trim(),
  }
}

afterEach(cleanup)

describe('IncomingAlarmBanner', () => {
  it('leads with Öffnen while the open Einsatz came from an alarm', () => {
    const { order, primary } = labels(false)
    expect(order).toEqual([ix.alarmOpen, ix.attachShort])
    expect(primary).toBe(ix.alarmOpen)
  })

  it('leads with «Zu Einsatz» while the open Einsatz was made by hand', () => {
    const { order, primary } = labels(true)
    // both actions stay reachable — only the emphasis moves
    expect(order).toEqual([ix.attachShort, ix.alarmOpen])
    expect(primary).toBe(ix.attachShort)
  })

  it('offers no «Zu Einsatz» at all while the open Einsatz is closed — and Öffnen is the one filled', () => {
    // review of #235: attached to a closed Einsatz, the dispatch's Zeiten and Meldung would land
    // in a closed record; App passes no onAttach then (isIncidentRunning)
    const { order, primary } = labels(true, false)
    expect(order).toEqual([ix.alarmOpen])
    expect(primary).toBe(ix.alarmOpen)
  })
})

describe('IncomingAlarmBanner · time', () => {
  it('reads today’s alarm as the clock alone, like every row (LISTS.10)', () => {
    labels(false)
    const sub = document.querySelector('.ml')?.textContent ?? ''
    expect(sub).toContain('Bachweg 1')
    expect(sub).not.toMatch(/\d\d\.\d\d\.,? \d\d:\d\d/)
    expect(sub).toMatch(/\d\d:\d\d/)
  })

  it('says when the alarm went out, not when it reached the board', () => {
    const dayBefore = Math.floor(Date.now() / 1000) - 26 * 3600
    render(
      <>
        <IncomingAlarmBanner
          alarms={[{ ...alarm, ts_create: dayBefore }]} dismissed={new Set()} onDismiss={() => {}} taking={null}
          attachFirst={false} onTake={() => {}}
        />
        <Meldeleiste />
      </>,
    )
    expect(document.querySelector('.ml')?.textContent).toContain(fmtWhen(new Date(dayBefore * 1000).toISOString(), { todayShort: true }))
  })
})

describe('IncomingAlarmBanner · several alarms', () => {
  it('names the one that went out last, also when older ones reached the board with it', () => {
    const sent = (divera_id: number, title: string, minutesAgo: number) =>
      ({ ...alarm, divera_id, title, ts_create: Math.floor(Date.now() / 1000) - minutesAgo * 60 })
    render(
      <>
        <IncomingAlarmBanner
          alarms={[sent(1, 'Ölspur', 300), sent(2, 'Wasser', 20), sent(3, 'Brand', 1)]} dismissed={new Set()}
          onDismiss={() => {}} taking={null} attachFirst={false} onTake={() => {}}
        />
        <Meldeleiste />
      </>,
    )
    expect(document.querySelector('.ml')?.textContent).toContain('Brand')
  })
})

// What ✕ put away has no strip in the Meldeleiste (17.11.2026): the alarm stays listed in the
// «Einsätze» lists, a hidden update has its row in the Einsatz menu (AppMenuRows)
describe('✕-ed alarms and updates', () => {
  it('an alarm whose row was ✕-ed leaves no row in the Meldeleiste', () => {
    render(
      <>
        <IncomingAlarmBanner alarms={[alarm]} dismissed={new Set([alarm.divera_id])} onDismiss={() => {}}
          taking={null} attachFirst={false} onTake={() => {}} />
        <Meldeleiste />
      </>,
    )
    expect(document.querySelectorAll('.ml-row')).toHaveLength(0)
  })

  it('a hidden «Alarm aktualisiert» leaves no row either; a pending one has its row', async () => {
    const { AlarmUpdateBanner } = await import('./Banners')
    const meta = (state: 'hidden' | 'pending') => ({
      id: 'inc-1', title: 'Brand',
      alarm_update: { state, at: new Date().toISOString(), title: 'Brand, Musterweg 21', lat: null, lng: null,
        fields: [{ field: 'text', current: 'Rauch', alarm: 'Rauch, Person vermisst', edited: false }] },
    }) as unknown as IncidentMeta
    const { unmount } = render(<><AlarmUpdateBanner meta={meta('hidden')} onChanged={() => {}} onEdit={() => {}} /><Meldeleiste /></>)
    expect(document.querySelectorAll('.ml-row')).toHaveLength(0)
    unmount()
    render(<><AlarmUpdateBanner meta={meta('pending')} onChanged={() => {}} onEdit={() => {}} /><Meldeleiste /></>)
    expect(document.querySelector('.ml-row')?.textContent).toContain(ix.alarmUpdate.title)
  })
})

// The take's «Rückgängig» rides the review row on the device that took it (owner pick «One at a
// time», 03.12.2026): a quiet word first, never weighing as much as «Passt».
describe('ReviewBanner · undo of the take', () => {
  const meta = { id: 'inc-1', title: 'Zimmerbrand', lng: 7.55, lat: 47.51, updated_at: new Date().toISOString() } as IncidentMeta
  const actions = (onUndo?: () => void) => {
    render(<><ReviewBanner meta={meta} onEdit={() => {}} onDone={() => {}} onUndo={onUndo} /><Meldeleiste /></>)
    return Array.from(document.querySelectorAll<HTMLElement>('.ml-act button'))
  }

  it('leads with a quiet «Rückgängig» while the take may be undone', () => {
    const b = actions(() => {})
    expect(b.map((x) => x.textContent?.trim())).toEqual([appConfig.copy.undo, appConfig.copy.edit, ix.ok])
    expect(b[0].classList.contains('quiet')).toBe(true)
  })

  it('shows no «Rückgängig» on any other device, or once confirmed or entered into', () => {
    expect(actions().map((x) => x.textContent?.trim())).toEqual([appConfig.copy.edit, ix.ok])
  })
})

// «Adresse nicht eindeutig – kein Kartenpunkt» (fwo-divera mock pick B, 13.12.2026): when the alarm
// source found no geocoder hit that fits the address, the row names that reason and the address to
// set by hand – not the bare «Kein Standort».
describe('ReviewBanner · no fitting pin', () => {
  const base = { id: 'inc-2', title: 'Brand Gebäude', address: 'Oberwil (BL), Mühlemattstrasse 37', updated_at: new Date().toISOString() }
  const subs = (meta: Partial<IncidentMeta>) => {
    render(<><ReviewBanner meta={{ ...base, ...meta } as IncidentMeta} onEdit={() => {}} onDone={() => {}} /><Meldeleiste /></>)
    return Array.from(document.querySelectorAll('.ml-sub'), (s) => s.textContent)
  }

  it('names the reason and the address while there is no pin', () => {
    expect(subs({ address_pin: 'no_fit' })).toEqual([ix.noFittingPin, 'Oberwil (BL), Mühlemattstrasse 37 – auf Karte setzen'])
    expect(document.querySelector('.ml-row')?.classList.contains('t-warn')).toBe(true)
  })

  it('reads as before once somebody set a pin, or without the reason', () => {
    expect(subs({ address_pin: 'no_fit', lng: 7.55, lat: 47.51 })).toEqual([ix.fromDivera])
    cleanup()
    expect(subs({})).toEqual([ix.noLocationOnMap])
  })
})
