// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { getMeldeleisteHost, registerMeldeleisteHost } from '../lib/meldeleisteHost'
import { readsStrip } from '../lib/laneVars'
import { readFileSync } from 'node:fs'
import { Meldeleiste } from './Meldeleiste'
import { useMeldung } from '../lib/useMeldung'
import type { Meldung } from '../lib/meldungen'
import { useIsPhone } from '../lib/useIsPhone'

vi.mock('../lib/useIsPhone', async (original) => ({ ...await original<typeof import('../lib/useIsPhone')>(), useIsPhone: vi.fn(() => false) }))

// What variant B promises, and nothing else: every pending message is a row of the same kind, in
// rank order, each carrying its own buttons — and the row BODY is inert, which is the complaint
// that started the rework (a tap meant to read a message took an alarm).
//
// Since 23.08. that rule is one notch narrower: the TITLE of a message that has somewhere to go
// is a control (Meldung · onOpen). Everything else in the body — the sub-line, the glyph, the
// space beside them — still does nothing, and these tests pin both halves of that.

/** publishes up to three messages and renders the strip that orders them */
function Host({ items }: { items: (Meldung | null)[] }) {
  useMeldung(items[0] ?? null)
  useMeldung(items[1] ?? null)
  useMeldung(items[2] ?? null)
  return <Meldeleiste />
}

const alarm: Meldung = {
  id: 'alarm:1', kind: 'alarm', tone: 'alarm', icon: 'bell', title: 'Neuer Alarm — Brand',
  actions: [{ label: 'Übernehmen', primary: true, onClick: () => {} }],
  dismiss: { label: 'Ausblenden', onClick: () => {} },
}
const reminder = (actions: Meldung['actions']): Meldung => ({
  id: 'reminder', kind: 'reminder', tone: 'warn', icon: 'bell', title: '1 Erinnerung fällig', actions,
})
const update: Meldung = {
  id: 'update', kind: 'update', tone: 'calm', icon: 'info', title: 'Update bereit',
  actions: [{ label: 'Später', onClick: () => {} }],
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.ml .ml-row'))

afterEach(cleanup)

describe('Meldeleiste', () => {
  // The ✕ column is alignment, not decoration: it exists to make every row's buttons end on one
  // line. With nothing dismissible in the strip there is no line to align to, and holding it open
  // only pads the right edge with 44px of nothing — which is what Bastian saw and asked about.
  it('holds the ✕ column open only when some row has a ✕', () => {
    render(<Host items={[reminder([{ label: 'Erledigt', primary: true, onClick: () => {} }])]} />)
    expect(document.querySelector('.ml .ml-x')).toBeNull()
    cleanup()
    render(<Host items={[alarm, reminder([{ label: 'Erledigt', primary: true, onClick: () => {} }])]} />)
    // the alarm's real ✕, and a held-open column on the row that has none
    expect(document.querySelectorAll('.ml .ml-x')).toHaveLength(2)
    expect(document.querySelectorAll('.ml .ml-x.ghost')).toHaveLength(1)
  })

  it('does not exist while nothing is pending', () => {
    render(<Host items={[]} />)
    expect(document.querySelector('.ml')).toBeNull()
  })

  it('shows every pending message as a row, ranked — nothing is folded away', () => {
    render(<Host items={[update, alarm, reminder([{ label: 'Erledigt', primary: true, onClick: () => {} }])]} />)
    expect(rows().map((r) => r.querySelector('.ml-title')?.textContent))
      .toEqual(['Neuer Alarm — Brand', '1 Erinnerung fällig', 'Update bereit'])
    // one live region for the layer, not one per message
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(1)
  })

  it('carries every row\'s own actions, so the second message is erledigt where it stands', () => {
    const done = vi.fn()
    const snooze = vi.fn()
    render(<Host items={[alarm, reminder([
      { label: 'Erledigt', primary: true, onClick: done },
      { label: '+10 min', onClick: snooze },
    ])]} />)

    const row = screen.getByText('1 Erinnerung fällig').closest('.ml-row')!
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Erledigt' }))
    expect(done).toHaveBeenCalledOnce()
    expect(snooze).not.toHaveBeenCalled()
  })

  it('leaves the row body inert — reading a message can never run it', () => {
    const take = vi.fn()
    render(<Host items={[{
      ...alarm, sub: 'Hauptstrasse 12, Oberwil',
      actions: [{ label: 'Übernehmen', primary: true, onClick: take }],
    }]} />)

    const title = screen.getByText('Neuer Alarm — Brand')
    // a message with nowhere to go has no control in its body at all
    expect(title.closest('button')).toBeNull()
    fireEvent.click(title)
    fireEvent.click(screen.getByText('Hauptstrasse 12, Oberwil'))
    fireEvent.click(rows()[0])
    expect(take).not.toHaveBeenCalled()
  })

  // The narrow version of the same rule, and the reason it is narrow: the words the operator is
  // reading are what they can follow, everything else around them stays dead.
  it('makes the TITLE the way in where the message has one — and only the title', () => {
    const open = vi.fn()
    const take = vi.fn()
    render(<Host items={[{
      ...alarm, sub: 'Hauptstrasse 12, Oberwil',
      actions: [{ label: 'Übernehmen', primary: true, onClick: take }],
      onOpen: { label: 'In Verlauf öffnen', onClick: open },
    }]} />)

    const title = screen.getByText('Neuer Alarm — Brand').closest('button')!
    expect(title).not.toBeNull()
    fireEvent.click(title)
    expect(open).toHaveBeenCalledOnce()

    // the sub-line and the rest of the row are still dead, and no third button appeared
    fireEvent.click(screen.getByText('Hauptstrasse 12, Oberwil'))
    fireEvent.click(rows()[0])
    expect(open).toHaveBeenCalledOnce()
    expect(take).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'In Verlauf öffnen' })).toBeNull()
  })

  // Voice control is spoken against what is on screen, so the accessible name has to contain the
  // visible words (WCAG 2.5.3) — and the visible words alone never say what following them does.
  it('names the title control with both halves: what the message is, and where it leads', () => {
    render(<Host items={[{ ...alarm, onOpen: { label: 'In Verlauf öffnen', onClick: () => {} } }]} />)
    const title = screen.getByRole('button', { name: 'Neuer Alarm — Brand · In Verlauf öffnen' })
    expect(title.title).toBe('In Verlauf öffnen')
  })

  it('holds the ✕ column open on a row that may not be dismissed, so the buttons line up', () => {
    // a due Wiedervorlage is erledigt or verschoben, never waved away — but its row still ends
    // on the same vertical line as the alarm's
    render(<Host items={[alarm, reminder([{ label: 'Erledigt', primary: true, onClick: () => {} }])]} />)
    const [alarmRow, reminderRow] = rows()
    expect(alarmRow.querySelector('button.ml-x')).not.toBeNull()
    expect(reminderRow.querySelector('button.ml-x')).toBeNull()
    expect(reminderRow.querySelector('.ml-x.ghost')).not.toBeNull()
  })

  // «Alarm aktualisiert» (Banners · AlarmUpdateBanner): two sub-lines, old struck and new marked –
  // as elements, never as HTML from the alarm
  it('paints a second sub-line and its emphasis as text, not markup', () => {
    render(<Host items={[{
      ...alarm,
      sub: ['Adresse Musterweg ', { del: '12' }, ' ', { ins: '21' }],
      sub2: ['Meldung Rauch', { ins: ', <b>Person</b> vermisst' }],
    }]} />)
    const [first, second] = Array.from(rows()[0].querySelectorAll('.ml-sub'))
    expect(first.textContent).toBe('Adresse Musterweg 12 21')
    expect(first.querySelector('del')?.textContent).toBe('12')
    expect(first.querySelector('ins')?.textContent).toBe('21')
    expect(second.querySelector('ins')?.textContent).toBe(', <b>Person</b> vermisst')
    expect(second.querySelector('ins b')).toBeNull()
  })

  // the strip repaints only when a row's face changes, so a tap must not run a handler a render old
  // (CodeRabbit on #755: «Bestimmen» kept the closure from the board, where it had no way back to it)
  it('a tap runs the handler the publisher wrote last, though nothing readable changed', async () => {
    const first = vi.fn()
    const latest = vi.fn()
    const row = (go: () => void): Meldung => ({ ...reminder([
      { label: 'Erledigt', onClick: go },
      { label: 'Bestimmen', menu: [{ label: 'Graf Eva', onClick: go }] },
    ]), dismiss: { label: 'Ausblenden', onClick: go } })
    const view = render(<Host items={[row(first)]} />)
    view.rerender(<Host items={[row(latest)]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Erledigt' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ausblenden' }))
    fireEvent.click(screen.getByRole('button', { name: 'Bestimmen' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Graf Eva' }))
    expect(first).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(3)
  })
})

/* staging r3: on the Trupp-Tafel two rows sat on the first crew's clock. There the strip folds to
 * its most urgent row plus a COUNT (CSS, 08-toasts · .az-tafel), and publishes its height so the
 * Tafel can stand below it. What is pinned here is the markup that CSS reads. */
// Backlog line of 24.12.2026, same cause as #1089: the strip came WITH its first message, and a live
// region speaks only what changes inside it, so an Atemschutz alarm on a quiet Einsatz was not read out.
describe('the strip for a screen reader', () => {
  it('says the first message from a region that stood there before it, then only what is new', () => {
    vi.useFakeTimers()
    try {
      const { rerender } = render(<Host items={[]} />)
      const region = screen.getByRole('status')
      const wait = () => act(() => { vi.advanceTimersByTime(100) })
      const lines = () => [...region.children]
      rerender(<Host items={[{ ...update, sub: 'Wird beim Neustart aktiv' }]} />)
      wait()
      expect(lines().map((l) => l.textContent)).toEqual(['Update bereit. Wird beim Neustart aktiv.'])

      const [first] = lines()
      rerender(<Host items={[{ ...update, sub: 'Wird beim Neustart aktiv' }, { ...alarm, title: 'Notfall · 02:13', said: 'Notfall' }]} />)
      expect(lines().map((l) => l.textContent)).toEqual(['Notfall.', 'Update bereit. Wird beim Neustart aktiv.'])
      expect(lines()[1]).toBe(first) // untouched, so not read again
      expect(screen.getByRole('status')).toBe(region)

      const spoken = region.firstElementChild!.firstChild
      rerender(<Host items={[update, { ...alarm, title: 'Notfall · 02:14', said: 'Notfall' }]} />)
      expect(region.firstElementChild!.firstChild).toBe(spoken) // a ticking clock says nothing
    } finally { vi.useRealTimers() }
  })
})

describe('the count the Tafel folds the rest into', () => {
  it('is a button naming how many more, that opens them all and closes them again', () => {
    render(<Host items={[alarm, reminder([]), update]} />)
    const more = screen.getByRole('button', { name: '+2 weitere Meldungen' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('.ml')!.classList.contains('ml-all')).toBe(false)
    fireEvent.click(more)
    expect(document.querySelector('.ml')!.classList.contains('ml-all')).toBe(true)
    expect(screen.getByRole('button', { name: 'Weniger anzeigen' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('does not count the missing Sicherungstrupp that stands as a line under the handover question', () => {
    const ask: Meldung = { id: 'handover', kind: 'handover', tone: 'info', title: 'Übernimmst du die Überwachung?' }
    const safety: Meldung = { id: 'safety', kind: 'safety', tone: 'warn', icon: 'warn', title: 'Kein Sicherungstrupp bereit', actions: [{ label: 'Bestimmen', menu: [] }] }
    render(<Host items={[update, safety, ask]} />)
    expect(rows().map((r) => r.querySelector('.ml-title')!.textContent)).toEqual([ask.title, update.title])
    expect(document.querySelectorAll('.ml .ml-line')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '+1 weitere Meldung' })).toBeTruthy()
  })

  it('on a phone a map message under an Atemschutz alarm is one line, and the line is its action', () => {
    const open = vi.fn()
    const map: Meldung = { id: 'basemap', kind: 'basemap', tone: 'warn', icon: 'layers', title: 'Keine Basiskarte für diesen Ausschnitt gespeichert', brief: 'Offline – keine Basiskarte hier', actions: [{ label: 'Was offline da ist', onClick: open }] }
    const az: Meldung = { id: 'az', kind: 'atemschutz', tone: 'alarm', icon: 'gauge', title: 'Atemschutz überfällig' }
    vi.mocked(useIsPhone).mockReturnValue(true)
    const { unmount } = render(<Host items={[map]} />)
    expect(document.querySelector('.ml-line')).toBeNull()
    unmount()
    render(<Host items={[map, az]} />)
    fireEvent.click(screen.getByRole('button', { name: `${map.brief} · Was offline da ist` }))
    expect(open).toHaveBeenCalledTimes(1)
    vi.mocked(useIsPhone).mockReturnValue(false)
  })

  it('is not there for a single row, and the strip publishes its height while it stands', () => {
    // onto what reads it (lib/laneVars) – never onto <html>, where it restyled the whole page
    const page = document.createElement('div')
    document.body.appendChild(page)
    const off = readsStrip(page)
    const { unmount } = render(<Host items={[alarm]} />)
    expect(document.querySelector('.ml-more')).toBeNull()
    expect(page.style.getPropertyValue('--ml-h')).toMatch(/px$/)
    expect(document.documentElement.style.getPropertyValue('--ml-h')).toBe('')
    unmount()
    expect(page.style.getPropertyValue('--ml-h')).toBe('')
    off?.(); page.remove()
  })
})

/* staging r4 W1: at 820 an alarm row lay over the Anwesenheit's tabs — a tap on «Zeitplan» landed
 * on «Zum Trupp». Every full page stands BELOW the strip: the shared shell moves down by
 * `--ml-push`, which the strip's own stylesheet derives from its height while it stands. The
 * geometry itself is the browser's; what is pinned here is that no shell rule forgets the push. */
describe('the pages stand below the strip', () => {
  const css = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  it('every inset of the shared shell includes --ml-push and the status bar', () => {
    const insets = [...css('src/components/Surface.module.css').matchAll(/:where\(\.shell\)\s*\{([^}]*)\}/g)]
      .map(([, body]) => body).filter((b) => /\binset\s*:/.test(b))
    expect(insets.length).toBeGreaterThanOrEqual(2) // the tablet one and the phone one
    for (const b of insets) {
      expect(b).toContain('var(--ml-push')
      // an iPad's status bar moves the top bar down, and the page with it (--under-bar holds it on a phone)
      expect(b).toMatch(/inset: calc\((88px \+ env\(safe-area-inset-top\)|var\(--under-bar\))/)
    }
  })

  it('the push is derived from the strip\'s measured height, and only while a strip stands', () => {
    const rules = [...css('src/styles/08-toasts.css').matchAll(/([^{}]+)\{([^{}]*--ml-push[^{}]*)\}/g)]
    expect(rules.length).toBeGreaterThanOrEqual(2)
    for (const [, sel, body] of rules) {
      expect(sel).toContain(':root:has(.ml)')
      expect(body).toContain('var(--ml-h')
    }
  })
})

/* staging r5 N3: at 820 the alarm row lay over the open Einsatz menu's card — a tap on the card
 * landed on «Zum Trupp». `.app` is position:fixed, so it is its own stacking context, and a strip
 * beside it at App root outranked everything in it, the top bar's menus included. The strip paints
 * INSIDE the open Einsatz's `.app` (lib/meldeleisteHost), where its 54 sits under the top bar's 56. */
describe('the strip paints inside the open Einsatz', () => {
  it('portals into the registered host, and comes back to where it is mounted when the host goes', () => {
    const app = document.createElement('div')
    app.className = 'app'
    document.body.appendChild(app)
    const { container } = render(<Host items={[alarm]} />)
    expect(container.querySelector('.ml')).not.toBeNull() // no Einsatz open: inline
    let release: (() => void) | undefined
    act(() => { release = registerMeldeleisteHost(app) })
    expect(app.querySelector('.ml')).not.toBeNull()
    expect(container.querySelector('.ml')).toBeNull()
    act(() => { release?.() })
    expect(container.querySelector('.ml')).not.toBeNull()
    app.remove()
  })

  it('a cleanup of an element that is no longer the host does not unregister its successor', () => {
    const a = document.createElement('div')
    const b = document.createElement('div')
    const releaseA = registerMeldeleisteHost(a)
    const releaseB = registerMeldeleisteHost(b)
    releaseA?.()
    expect(getMeldeleisteHost()).toBe(b)
    releaseB?.()
    expect(getMeldeleisteHost()).toBeNull()
  })
  // owner pick UX journeys B3·4 (25.11.2026): «Einsatzdaten prüfen» shows what «Passt» confirms.
  // The text arrives after the row – the strip must repaint for it, not keep the bare row.
  it('a quote row shows its head and text, and repaints when the text arrives', () => {
    const review = (quote?: Meldung['quote']): Meldung => ({
      id: 'review:1', kind: 'review', tone: 'info', icon: 'flag', title: 'Einsatzdaten prüfen', quote,
      actions: [{ label: 'Passt', primary: true, onClick: () => {} }],
    })
    const { rerender } = render(<Host items={[review()]} />)
    expect(document.querySelector('.ml .ml-quote')).toBeNull()
    rerender(<Host items={[review({ head: 'BRAND: Zimmerbrand', text: 'Eine Person wird vermisst.' })]} />)
    const quote = document.querySelector<HTMLElement>('.ml .ml-row.quote .ml-quote')!
    expect(within(quote).getByText('BRAND: Zimmerbrand')).toBeTruthy()
    expect(within(quote).getByText('Eine Person wird vermisst.')).toBeTruthy()
  })
})
