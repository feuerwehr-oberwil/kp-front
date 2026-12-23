// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { ConfirmCard } from './ConfirmCard'
import { Sheet } from './Sheet'

afterEach(cleanup)

const ask = { title: 'Abmelden?', message: 'Danach …', confirmLabel: 'Abmelden', cancelLabel: 'Abbrechen' }

describe('ConfirmCard · initial focus', () => {
  // a keyboard cover's Enter pressed «to get the dialog away» must not confirm a destructive ask
  it('focuses «Abbrechen» first on a danger ask', async () => {
    render(<ConfirmCard open {...ask} danger onResolve={vi.fn()} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Abbrechen' })))
  })

  it('focuses the confirm on an ordinary ask — the operator came here to do it', async () => {
    render(<ConfirmCard open {...ask} onResolve={vi.fn()} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Abmelden' })))
  })
})

// button sweep SHEETS.1 (17.11.2026): a remove carries the bin – in a confirm too, but only where
// the danger answer IS a removal («Abmelden» is a danger and no bin)
describe('ConfirmCard · the bin', () => {
  it('leads a removing danger answer with the bin, and leaves a plain danger answer bare', () => {
    render(<ConfirmCard open title="Übung löschen?" message="" confirmLabel="Endgültig löschen" cancelLabel="Abbrechen" danger bin onResolve={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Endgültig löschen' }).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Abbrechen' }).querySelector('svg')).toBeNull()
    cleanup()
    render(<ConfirmCard open {...ask} danger onResolve={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Abmelden' }).querySelector('svg')).toBeNull()
  })

  it('puts it on a removing alternative («Verwerfen»), not on the confirm beside it', () => {
    render(<ConfirmCard open message="" confirmLabel="Speichern" cancelLabel="Weiterzeichnen" altLabel="Verwerfen" altDanger bin onResolve={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Verwerfen' }).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Speichern' }).querySelector('svg')).toBeNull()
  })
})

// the double-contact question: «OK» (writes nothing) is the one a reflex presses (25.09.2026)
describe('ConfirmCard · safeAnswer', () => {
  const echo = { message: 'T1: Kontakt wurde vor 21 s schon bestätigt.', confirmLabel: 'Nochmals', cancelLabel: 'OK' }

  it('makes the safe answer the filled, focused, right-hand button and the confirm the quiet one', async () => {
    render(<ConfirmCard open {...echo} safeAnswer="cancel" onResolve={vi.fn()} />)
    const ok = screen.getByRole('button', { name: 'OK' })
    const again = screen.getByRole('button', { name: 'Nochmals' })
    await waitFor(() => expect(document.activeElement).toBe(ok))
    expect(ok.className).toContain('primary')
    expect(again.className).not.toContain('primary')
    const order = Array.from(document.querySelectorAll('.confirm-actions button')).map((b) => b.textContent)
    expect(order).toEqual(['Nochmals', 'OK'])
  })

  it('still answers true for the confirm and false for the safe answer', () => {
    const onResolve = vi.fn()
    render(<ConfirmCard open {...echo} safeAnswer="cancel" onResolve={onResolve} />)
    screen.getByRole('button', { name: 'OK' }).click()
    expect(onResolve).toHaveBeenLastCalledWith(false)
    screen.getByRole('button', { name: 'Nochmals' }).click()
    expect(onResolve).toHaveBeenLastCalledWith(true)
  })
})

describe('ConfirmCard · safeAnswer on the alternative', () => {
  it('focuses and fills the alternative, and the confirm goes quiet', async () => {
    render(<ConfirmCard open message="1 Trupp noch angemeldet." confirmLabel="Schliessen" cancelLabel="Abbrechen"
      altLabel="Zur Tafel" safeAnswer="alt" onResolve={vi.fn()} />)
    const alt = screen.getByRole('button', { name: 'Zur Tafel' })
    await waitFor(() => expect(document.activeElement).toBe(alt))
    expect(alt.className).toContain('primary')
    expect(screen.getByRole('button', { name: 'Schliessen' }).className).not.toContain('primary')
  })

  // owner pick «Trupps noch drin» mock 4 (06.11.2026): one order on every device, the safe answer
  // last – on its own full-width row (08-toasts · .confirm-card-safe); the crews one per line
  it('stands Abbrechen · confirm · safe answer, and names each item on its own line', () => {
    render(<ConfirmCard open message="2 Trupps sind noch drin:" confirmLabel="Trotzdem abschliessen" cancelLabel="Abbrechen"
      altLabel="Zur Tafel" safeAnswer="alt" onResolve={vi.fn()}
      items={[{ head: 'Trupp 4', text: 'Weber Fabian / Moser Simon' }, { text: 'Frei Nora' }]} />)
    expect(document.querySelector('.confirm-card')?.classList.contains('confirm-card-safe')).toBe(true)
    const order = Array.from(document.querySelectorAll('.confirm-actions button')).map((b) => b.textContent)
    expect(order).toEqual(['Abbrechen', 'Trotzdem abschliessen', 'Zur Tafel'])
    const lines = Array.from(document.querySelectorAll('.confirm-line'))
    expect(lines.map((l) => l.textContent)).toEqual(['Trupp 4 – Weber Fabian / Moser Simon', 'Frei Nora'])
    expect(lines[0].querySelector('b')?.textContent).toBe('Trupp 4')
  })

  // UI sweep 29.11.2026: on a phone the card is taller than the screen. Only `.confirm-body`
  // scrolls (08-toasts), so the question and the focused safe answer must both stand outside it.
  it('keeps the title and the answers out of the scrolling body', async () => {
    render(<ConfirmCard open title="Trupps noch drin" message="2 Trupps sind noch drin:" confirmLabel="Trotzdem abschliessen"
      cancelLabel="Abbrechen" altLabel="Zur Tafel" safeAnswer="alt" onResolve={vi.fn()} items={[{ text: 'Frei Nora' }]}
      subject={{ head: 'Zimmerbrand', text: 'Zeit Alarmierung 23:58' }} />)
    const body = document.querySelector('.confirm-body')!
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zur Tafel' })))
    expect(body.contains(screen.getByText('Frei Nora'))).toBe(true)
    expect(body.contains(screen.getByRole('heading', { name: 'Trupps noch drin' }))).toBe(false)
    expect(body.contains(document.activeElement)).toBe(false)
    // …and WHICH Einsatz it closes stands beside the answers, never scrolled away from them
    expect(body.contains(screen.getByText('Zimmerbrand'))).toBe(false)
  })

  // polish sweep 22.12.2026: the consequence was cut in the middle on a phone, and nothing showed
  // that the text scrolls
  it('keeps the consequence above the answers, and marks the end of the list that hides more', () => {
    const height = (key: 'clientHeight' | 'scrollHeight', px: number) =>
      vi.spyOn(Element.prototype, key, 'get').mockReturnValue(px)
    height('clientHeight', 180); height('scrollHeight', 400)
    render(<ConfirmCard open title="Trupps noch drin" message="2 Trupps sind noch drin:" confirmLabel="Trotzdem abschliessen"
      cancelLabel="Abbrechen" onResolve={vi.fn()} items={[{ text: 'Frei Nora' }]} noteLead="Mit dem Abschluss endet …" note="Danach nur noch lesen." />)
    const body = document.querySelector('.confirm-body')!
    expect(body.contains(screen.getByText('2 Trupps sind noch drin:'))).toBe(false)
    for (const said of ['Mit dem Abschluss endet …', 'Danach nur noch lesen.']) {
      const line = screen.getByText(said)
      expect(body.contains(line)).toBe(false)
      expect(line.compareDocumentPosition(screen.getByRole('button', { name: 'Abbrechen' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    expect(body.className).toBe('confirm-body more-bottom')
    body.scrollTop = 220
    fireEvent.scroll(body)
    expect(body.className).toBe('confirm-body more-top')
    vi.restoreAllMocks()
  })
})

describe('ConfirmCard · open-point rows', () => {
  it('a done row shows its read-out and a check, no chevron', () => {
    render(<ConfirmCard open {...ask} items={[{ label: 'Einsatzende', end: 'jetzt 23:41 Uhr', done: true, onClick: vi.fn() }]} onResolve={vi.fn()} />)
    expect(screen.getByText('jetzt 23:41 Uhr')).toBeTruthy()
    expect(document.querySelector('.confirm-list-done')).toBeTruthy()
    expect(document.querySelector('.confirm-list-chev')).toBeNull()
  })
})

// a confirm asked FROM a sheet («Eingangsdruck tief – bestätigen?» on the Trupp form) is mounted
// outside that sheet's tree: one Esc answers the confirm alone, the sheet stands (CONT.2)
describe('ConfirmCard · over a sheet', () => {
  it('takes its own Escape – the sheet under it stays open', async () => {
    const closeSheet = vi.fn()
    const onResolve = vi.fn()
    render(<>
      <Sheet open onClose={closeSheet} title="Trupp"><input aria-label="Druck" /></Sheet>
      <ConfirmCard open {...ask} onResolve={onResolve} />
    </>)
    await waitFor(() => expect(document.activeElement?.closest('.confirm-card')).toBeTruthy())
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith(false))
    expect(closeSheet).not.toHaveBeenCalled()
  })
})
