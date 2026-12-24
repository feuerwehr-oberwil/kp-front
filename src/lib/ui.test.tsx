// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MAX_TOASTS, Overlays, toast, undoToast, updateToast, dismissToast, confirmDialog, openPhoto } from './ui'
import { noteRemoteChanges } from './undoKeys'
import { appConfig } from '../config/appConfig'

afterEach(async () => {
  // toasts leave in two phases now (mark `.out`, remove .16s later) and the store is
  // module-level — no pill may leak into the next test, fading or standing. A fake clock
  // flushes its own exits; on real timers a running exit ends by itself (.16s).
  if (vi.isFakeTimers()) act(() => { vi.runAllTimers() })
  else await waitFor(() => expect(document.querySelector('.toast.out')).toBeNull())
  cleanup()
  // what still stands (a pill on a real clock, a held one): a host without toasts clears the
  // store (`muteToasts`), and a fake clock plays those exits
  vi.useFakeTimers({ shouldClearNativeTimers: true })
  render(<Overlays toasts={false} />)
  act(() => { vi.runAllTimers() })
  cleanup()
  vi.useRealTimers()
})

describe('confirmDialog (Base UI AlertDialog)', () => {
  it('shows the message and resolves true when the confirm action is clicked', async () => {
    render(<Overlays />)
    let p!: Promise<boolean>
    act(() => { p = confirmDialog({ title: 'Löschen?', message: 'Wirklich löschen?', confirmLabel: 'Löschen', cancelLabel: 'Abbrechen', danger: true }) })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(screen.getByText('Wirklich löschen?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await expect(p).resolves.toBe(true)
  })

  // the request copies its fields one by one: a field the card knows but the request drops never shows
  it('shows the lead line above the note', () => {
    render(<Overlays />)
    act(() => { void confirmDialog({ message: 'X?', noteLead: 'Die Überwachung endet.', note: 'Danach nur noch lesen.', confirmLabel: 'Ja', cancelLabel: 'Nein' }) })
    const lead = screen.getByText('Die Überwachung endet.')
    expect(lead.compareDocumentPosition(screen.getByText('Danach nur noch lesen.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  // …the same for the remove's bin (button sweep SHEETS.1): it reached the card only once the request carried it
  it('leads a removing danger answer with the bin', () => {
    render(<Overlays />)
    act(() => { void confirmDialog({ message: 'X?', confirmLabel: 'Endgültig löschen', cancelLabel: 'Abbrechen', danger: true, bin: true }) })
    expect(screen.getByRole('button', { name: 'Endgültig löschen' }).querySelector('svg')).toBeTruthy()
  })

  it('resolves false when cancelled', async () => {
    render(<Overlays />)
    let p!: Promise<boolean>
    act(() => { p = confirmDialog({ message: 'X?', confirmLabel: 'Ja', cancelLabel: 'Nein' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Nein' }))
    await expect(p).resolves.toBe(false)
  })

  it('resolves false on Escape', async () => {
    render(<Overlays />)
    let p!: Promise<boolean>
    act(() => { p = confirmDialog({ message: 'X?', confirmLabel: 'Ja', cancelLabel: 'Nein' }) })
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    await expect(p).resolves.toBe(false)
  })

  /* the ask with two answers («nicht eingesetzt» abmelden vs. entfernen): the third button
   * resolves 'alt', and dismissal still means neither — never the alternative by default */
  it('offers an alternative third button and resolves it as \'alt\'', async () => {
    render(<Overlays />)
    let p!: Promise<boolean | 'alt'>
    act(() => {
      p = confirmDialog({
        message: 'Abmelden statt entfernen?',
        confirmLabel: 'Nicht eingesetzt', cancelLabel: 'Abbrechen',
        altLabel: 'Entfernen', altDanger: true,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Entfernen' }))
    await expect(p).resolves.toBe('alt')
  })

  /* staging r3 F5: a chain of questions (the Abschluss) reused ONE dialog node, so the focus of
   * the button tapped in question 1 stayed on the same-placed button in question 2 — and Enter
   * closed the Einsatz through «5 Personen noch vermisst». Every question mounts fresh and lands
   * on its own safe answer. (The next question is asked in the SAME batch as the answer, the way
   * the browser runs it — in jsdom a render between the two would hide the bug.) */
  it('a chained question mounts fresh: tap «Trotzdem» on Q1, and Q2 has the focus on ITS safe answer', async () => {
    render(<Overlays />)
    let second!: Promise<boolean>
    act(() => { void confirmDialog({ title: 'Q1', message: 'Noch drin', confirmLabel: 'Trotzdem abschliessen', cancelLabel: 'Zur Tafel', safeAnswer: 'cancel' }) })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zur Tafel' })))
    // the tap moves the focus onto «Trotzdem» — exactly what used to be carried over
    const go = screen.getByRole('button', { name: 'Trotzdem abschliessen' })
    go.focus()
    act(() => {
      fireEvent.click(go)
      second = confirmDialog({ title: 'Q2', message: 'Vermisst', confirmLabel: 'Trotzdem abschliessen', cancelLabel: 'Zur Suche', safeAnswer: 'cancel' })
    })
    expect(screen.getByRole('alertdialog').textContent).toContain('Vermisst')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zur Suche' })))
    // …so Enter (a click on the focused button) answers the SAFE way
    fireEvent.click(document.activeElement as HTMLElement)
    await expect(second).resolves.toBe(false)
  })
})

// 25.09.2026
describe('undoToast outlives remote merges', () => {
  it('declines once a merge changed a record its «Rückgängig» would write', () => {
    vi.useFakeTimers() // afterEach flushes what these leave standing
    render(<Overlays />)
    const onUndo = vi.fn()
    act(() => { undoToast('Block entfernt', onUndo, ['attendance:p1']) })
    act(() => noteRemoteChanges(['attendance:p1']))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.undo }))
    expect(onUndo).not.toHaveBeenCalled()
    expect(screen.getByText(appConfig.copy.undoLost)).toBeTruthy()
  })

  it('acts when the merge changed other records, and when a predicate guard still holds', () => {
    vi.useFakeTimers() // afterEach flushes what these leave standing
    render(<Overlays />)
    const onUndo = vi.fn()
    act(() => { undoToast('Block entfernt', onUndo, ['attendance:p1']) })
    act(() => noteRemoteChanges(['attendance:p2']))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.undo }))
    expect(onUndo).toHaveBeenCalledTimes(1)
  })

  it('asks a predicate guard at the press', () => {
    vi.useFakeTimers() // afterEach flushes what these leave standing
    render(<Overlays />)
    const onUndo = vi.fn()
    let standing = true
    act(() => { undoToast('Geschoss gelöscht', onUndo, () => standing) })
    standing = false
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.undo }))
    expect(onUndo).not.toHaveBeenCalled()
  })
})

describe('toast with an action (confirm-with-undo)', () => {
  it('renders the action button; tapping it runs the handler and dismisses the toast', async () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => toast('Geschoss entfernt', { action: { label: 'Rückgängig', onClick } }))

    expect(screen.getByText('Geschoss entfernt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Rückgängig' }))

    expect(onClick).toHaveBeenCalledTimes(1)
    // gone once the exit fade has played (dismissal is two-phase now)
    await waitFor(() => expect(screen.queryByText('Geschoss entfernt')).toBeNull())
  })

  it('gives an actioned toast a longer default lifetime than a plain one', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    act(() => {
      toast('plain')
      toast('mit Undo', { action: { label: 'Rückgängig', onClick: vi.fn() } })
    })

    act(() => vi.advanceTimersByTime(3000)) // past the plain 2.8s default
    expect(screen.queryByText('plain')).toBeNull()
    expect(screen.getByText('mit Undo')).toBeTruthy()

    act(() => vi.advanceTimersByTime(3500)) // past the 6s action default
    expect(screen.queryByText('mit Undo')).toBeNull()
  })
})

describe('toast timing', () => {
  it('announces through one shared live region instead of nesting status regions', async () => {
    render(<Overlays />)
    let id!: number
    act(() => { id = toast('Einmal ansagen') })

    const host = document.querySelector('.toaster')!
    const item = screen.getByText('Einmal ansagen').closest('.toast')!
    expect(host.getAttribute('aria-live')).toBe('polite')
    expect(item.getAttribute('role')).toBeNull()
    act(() => dismissToast(id))
    await waitFor(() => expect(screen.queryByText('Einmal ansagen')).toBeNull())
  })

  it('keeps a long message visible long enough to read', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    const message = `Server: ${'Eine ausführliche Fehlermeldung. '.repeat(4)}`.trim()
    act(() => { toast(message) })

    act(() => vi.advanceTimersByTime(3000))
    expect(screen.getByText(message)).toBeTruthy()
    act(() => vi.advanceTimersByTime(7001))
    expect(screen.queryByText(message)).toBeNull()
  })
})

describe('sticky/updatable toast (live print status)', () => {
  it('a sticky toast stays put, then updateToast patches it in place', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    let id!: number
    act(() => { id = toast('An Stationsdrucker gesendet', { sticky: true, icon: 'check' }) })

    act(() => vi.advanceTimersByTime(10_000)) // no auto-dismiss while sticky
    expect(screen.getByText('An Stationsdrucker gesendet')).toBeTruthy()

    act(() => updateToast(id, 'Wird gedruckt …', { icon: 'printer' }))
    expect(screen.queryByText('An Stationsdrucker gesendet')).toBeNull()
    expect(screen.getByText('Wird gedruckt …')).toBeTruthy()

    act(() => updateToast(id, 'Gedruckt', { icon: 'check', duration: 4000 }))
    expect(screen.getByText('Gedruckt')).toBeTruthy()
    act(() => vi.advanceTimersByTime(4001)) // terminal state auto-dismisses…
    act(() => vi.advanceTimersByTime(200)) // …and the exit fade carries it out
    expect(screen.queryByText('Gedruckt')).toBeNull()
  })

  it('a step chain renders every stage and keeps the plain sentence for screen readers', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    let id!: number
    act(() => {
      id = toast('An Stationsdrucker gesendet', {
        sticky: true,
        steps: [
          { label: 'Gesendet', state: 'now', icon: 'check' },
          { label: 'Wird gedruckt', state: 'future' },
          { label: 'Gedruckt', state: 'future' },
        ],
      })
    })
    // the chain shows where the job is AND what is still to come...
    expect(screen.getByText('Gesendet')).toBeTruthy()
    expect(screen.getByText('Wird gedruckt')).toBeTruthy()
    expect(screen.getByText('Gedruckt')).toBeTruthy()
    // ...while the announcement stays a sentence — three stage names read aloud say nothing
    expect(screen.getByText('An Stationsdrucker gesendet')).toBeTruthy()

    act(() => updateToast(id, 'Wird gedruckt …', {
      steps: [
        { label: 'Gesendet', state: 'done', icon: 'check' },
        { label: 'Wird gedruckt', state: 'now', icon: 'printer' },
        { label: 'Gedruckt', state: 'future' },
      ],
    }))
    const pill = screen.getByText('Wird gedruckt …').closest('.toast')!
    const activity = pill.querySelector('.toast-step.now svg')
    expect(activity?.getAttribute('aria-hidden')).toBe('true')
    expect([...activity!.querySelectorAll('path')].some(path => path.getAttribute('pathLength') === '100')).toBe(true)
    act(() => updateToast(id, 'Druck fehlgeschlagen', { steps: null, icon: 'warn', tone: 'fail' }))
    expect(pill.querySelector('.toast-step.now')).toBeNull()
    act(() => dismissToast(id))
  })

  // ⚠️ The red trace in the pill is for FAILURES (review 24.09.2026): the print pill is neutral
  // while queued/printing (FEEDBACK.11), and a busy printer must not read as a broken one.
  it('tints only a failure: the running print job keeps the neutral pill, its failure does not', () => {
    render(<Overlays />)
    let id!: number
    const chain = [{ label: 'Gesendet', state: 'now' as const, icon: 'check' as const }, { label: 'Gedruckt', state: 'future' as const }]
    act(() => { id = toast('An Stationsdrucker gesendet', { sticky: true, steps: chain }) })
    const pill = () => screen.getByText(/Stationsdrucker|Druck fehlgeschlagen/).closest('.toast')!
    expect(pill().className).not.toContain('toast-warn')
    expect(pill().className).not.toContain('toast-fail')
    act(() => updateToast(id, 'Druck fehlgeschlagen', { icon: 'warn', tone: 'fail' }))
    expect(pill().className).toContain('toast-fail')
    // …and an ordinary failure toast is one too
    act(() => { toast('Synchronisierung fehlgeschlagen', { tone: 'fail' }) })
    expect(screen.getByText('Synchronisierung fehlgeschlagen').closest('.toast')!.className).toContain('toast-fail')
    // a WARNING is not a failure (UI sweep 29.11.2026): amber like the strip's warn row, no red trace
    act(() => { toast('Teilweise geladen', { tone: 'warn' }) })
    const warn = screen.getByText('Teilweise geladen').closest('.toast')!.className
    expect(warn).toContain('toast-warn')
    expect(warn).not.toContain('toast-fail')
  })

  it('dismissToast removes a sticky toast and updateToast on an unknown id is a no-op', async () => {
    render(<Overlays />)
    let id!: number
    act(() => { id = toast('sticky', { sticky: true }) })
    act(() => dismissToast(id))
    // a leaving toast must also swallow updates — nothing may revive a pill mid-exit
    act(() => updateToast(id, 'ghost'))
    expect(screen.queryByText('ghost')).toBeNull()
    await waitFor(() => expect(screen.queryByText('sticky')).toBeNull())
    act(() => updateToast(id, 'ghost'))
    expect(screen.queryByText('ghost')).toBeNull()
  })
})

// Action toasts can be dismissed immediately when their bounded stack is in the way.
describe('getting a confirm-with-undo toast out of the way', () => {
  /** a control of the toast carrying `text` — the store is module-level, so a previous test's pill
   *  may still stand, and since 25.09.2026 every timed pill has a ✕ of its own (see the note below) */
  const inPill = (text: string, sel: string) => screen.getByText(text).closest('.toast')!.querySelector(sel) as HTMLElement
  const drag = (el: Element, dx: number) => {
    fireEvent.pointerDown(el, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: dx })
    fireEvent.pointerUp(el, { pointerId: 1, clientX: dx })
    // a pointer click: detail 1 (a keyboard activation is detail 0)
    fireEvent.click(el, { detail: 1 })
  }

  it('closes on the ✕ without undoing anything', async () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => { toast('mit ✕ weg', { action: { label: 'Rückgängig', onClick } }) })
    fireEvent.click(inPill('mit ✕ weg', '.toast-x'))
    await waitFor(() => expect(screen.queryByText('mit ✕ weg')).toBeNull())
    expect(onClick).not.toHaveBeenCalled()
  })

  it('flicks away without undoing anything — a flick ends on the button, but is not a press', async () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => { toast('weggewischt', { action: { label: 'Rückgängig', onClick } }) })
    drag(inPill('weggewischt', '.toast-action'), 90)
    await waitFor(() => expect(screen.queryByText('weggewischt')).toBeNull())
    expect(onClick).not.toHaveBeenCalled()
  })

  // design pass 18.11.2026 A8: the pill sprang back, but the press was a drag on its way somewhere
  it('an aborted flick on «Rückgängig» does not undo — the click it ends in is not a tap', () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => { toast('fast weggewischt', { action: { label: 'Rückgängig', onClick } }) })
    drag(inPill('fast weggewischt', '.toast-action'), 30)
    expect(onClick).not.toHaveBeenCalled()
    expect(screen.getByText('fast weggewischt')).toBeTruthy()
  })

  it('the release point counts: a last move near the start, a release far away is still a drag', () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => { toast('weit losgelassen', { action: { label: 'Rückgängig', onClick } }) })
    const el = inPill('weit losgelassen', '.toast-action')
    fireEvent.pointerDown(el, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 5 })
    fireEvent.pointerUp(el, { pointerId: 1, clientX: 30 })
    fireEvent.click(el, { detail: 1 })
    expect(onClick).not.toHaveBeenCalled()
  })

  it('Enter on «Rückgängig» undoes, even right after an aborted drag', () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => { toast('per Taste', { action: { label: 'Rückgängig', onClick } }) })
    const el = inPill('per Taste', '.toast-action')
    drag(el, 30)
    fireEvent.click(el, { detail: 0 })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  // …and a shaky press is still a press: the button is a target first and a slider second
  it('still undoes when the finger barely moved', async () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => { toast('zittrig gedrückt', { action: { label: 'Rückgängig', onClick } }) })
    drag(inPill('zittrig gedrückt', '.toast-action'), 6)
    expect(onClick).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByText('zittrig gedrückt')).toBeNull())
  })
})

// The flick used to live only on the action cluster (Rückgängig/✕); the whole pill follows a
// horizontal drag now, so a message with no action cluster at all can be swiped away too.
// ⚠️ Look each pill up by its OWN text via `closest('.toast')`, never "the last `.toast` in the
// DOM" — the store is module-level and a previous test's still-visible pill can outlive its test,
// and the stack renders NEWEST-first (see Overlays), so a position-based lookup would as often as
// not grab someone else's toast.
describe('swiping the whole toast pill', () => {
  const pillFor = (text: string) => screen.getByText(text).closest('.toast') as HTMLElement
  const swipe = (el: Element, dx: number) => {
    fireEvent.pointerDown(el, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: dx })
    fireEvent.pointerUp(el, { pointerId: 1, clientX: dx })
  }

  it('dismisses a plain toast on a drag past the flick threshold — no click needed', async () => {
    render(<Overlays />)
    act(() => { toast('weggewischte Nachricht') })
    swipe(pillFor('weggewischte Nachricht'), 90)
    await waitFor(() => expect(screen.queryByText('weggewischte Nachricht')).toBeNull())
  })

  it('springs back below the threshold — the pill stays, a tap on it keeps it, only the ✕ closes', () => {
    // one clock for the whole case: a dismissal drops the node .16s later (lib/ui · dismissToast),
    // and the toast's own time (2.8 s) never runs out in the 750 ms advanced here
    vi.useFakeTimers()
    try {
      const settle = () => act(() => { vi.advanceTimersByTime(250) })
      render(<Overlays />)
      act(() => { toast('kaum bewegt') })
      swipe(pillFor('kaum bewegt'), 10)
      settle()
      expect(screen.getByText('kaum bewegt')).toBeTruthy()
      // 05.10.2026, owner: «close on tapping the close button not the entire toast»
      fireEvent.click(pillFor('kaum bewegt'))
      fireEvent.click(screen.getByText('kaum bewegt'))
      settle()
      expect(screen.getByText('kaum bewegt')).toBeTruthy()
      fireEvent.click(pillFor('kaum bewegt').querySelector('.toast-x')!)
      settle()
      expect(screen.queryByText('kaum bewegt')).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('dragging the message area of an action toast dismisses it without running the undo', async () => {
    render(<Overlays />)
    const onClick = vi.fn()
    act(() => { toast('Aktion weggewischt', { action: { label: 'Rückgängig', onClick } }) })
    swipe(screen.getByText('Aktion weggewischt'), 90)
    await waitFor(() => expect(screen.queryByText('Aktion weggewischt')).toBeNull())
    expect(onClick).not.toHaveBeenCalled()
  })

  // design pass 18.11.2026 A7: the browser took the touch for a scroll of the stack
  it('a cancelled drag springs back and never dismisses, however far it went', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    act(() => { toast('Scroll statt Wisch') })
    const pill = pillFor('Scroll statt Wisch')
    fireEvent.pointerDown(pill, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(pill, { pointerId: 1, clientX: 90 })
    expect(pill.style.transform).toBe('translateX(90px)')
    fireEvent.pointerCancel(pill, { pointerId: 1, clientX: 90 })
    expect(pill.style.transform).toBe('')
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByText('Scroll statt Wisch')).toBeTruthy()
  })

  // B6: a toast must not leave from under the finger that is reading or swiping it
  it('a finger on the pill holds its clock; the time left runs from the release', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    act(() => { toast('gehalten', { duration: 3000 }) })
    const pill = pillFor('gehalten')
    act(() => { vi.advanceTimersByTime(2000) })
    fireEvent.pointerDown(pill, { pointerId: 1, clientX: 0 })
    act(() => { vi.advanceTimersByTime(5000) })
    expect(screen.getByText('gehalten')).toBeTruthy()
    fireEvent.pointerUp(pill, { pointerId: 1, clientX: 0 })
    act(() => { vi.advanceTimersByTime(900) })
    expect(screen.getByText('gehalten')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.queryByText('gehalten')).toBeNull()
  })

  // ToastAction keeps its OWN drag (see ui.tsx) — starting a press on Rückgängig/✕ must never
  // also arm the whole-pill drag underneath it, or the two would fight over one touch.
  it('does not arm the whole-pill drag when the drag starts on the action cluster', () => {
    render(<Overlays />)
    act(() => { toast('nur Cluster', { action: { label: 'Rückgängig', onClick: vi.fn() } }) })
    const pill = pillFor('nur Cluster')
    swipe(pill.querySelector('.toast-action')!, 30) // below the button's own 56px flick
    expect(pill.style.transform).toBe('')
  })

  // No JS-side prefers-reduced-motion branch here on purpose (see ToastRow's comment): the travel
  // is a plain CSS transition, so it is already zeroed by the app-wide reduced-motion rule
  // (03-map.css) the same way every other CSS-only motion in the app is — nothing to unit-test.
})

// The viewer's «Herunterladen» href is row data another device wrote — only what safeHref
// (lib/mediaUrl) vouches for may become the link. Defence in depth beside the ingest validation.
describe('photo viewer download link', () => {
  const dl = appConfig.copy.photoViewer.download
  // the photo request is module state like a toast — close it so no viewer leaks into other
  // tests. By class, not by name: a lingering toast's ✕ answers to «Schliessen» too.
  const closeViewer = () => fireEvent.click(document.querySelector('.photo-view .ctx-x')!)

  it('offers the download for the app’s own media URL', () => {
    render(<Overlays />)
    act(() => openPhoto('/api/media/abc', { filename: 'foto.jpg' }))
    expect(screen.getByText(dl).closest('a')?.getAttribute('href')).toBe('/api/media/abc')
    closeViewer()
  })

  it('…and for an offline photo’s locally minted blob: URL', () => {
    render(<Overlays />)
    act(() => openPhoto('blob:https://front.example/1', { filename: 'foto.jpg' }))
    expect(screen.getByText(dl).closest('a')?.getAttribute('href')).toBe('blob:https://front.example/1')
    closeViewer()
  })

  it('a poisoned row URL gets no download link — the viewer itself still opens', () => {
    render(<Overlays />)
    act(() => openPhoto('javascript:alert(1)', { filename: 'foto.jpg', caption: 'Bild' }))
    expect(screen.getByRole('dialog', { name: 'Bild' })).toBeTruthy()
    expect(screen.queryByText(dl)).toBeNull()
    closeViewer()
  })
})

describe('toast · a `kind` replaces its predecessor instead of stacking', () => {
  // 3am test r4, 26.09.2026: three «+ OG» taps stacked three identical «Geschoss hinzugefügt ·
  // Rückgängig» pills over the stack's own «+ UG»
  it('the second toast of a kind takes the first one\'s place; other toasts are left alone', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    act(() => { toast('Anderes') })
    act(() => { toast('2. OG hinzugefügt', { kind: 'storey' }) })
    act(() => { toast('3. OG hinzugefügt', { kind: 'storey' }) })
    act(() => { vi.advanceTimersByTime(200) }) // the replaced pill's exit
    expect(screen.queryByText('2. OG hinzugefügt')).toBeNull()
    expect(screen.getByText('3. OG hinzugefügt')).toBeTruthy()
    expect(screen.getByText('Anderes')).toBeTruthy()
  })

  it('without a kind, toasts still stack as before', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    act(() => { toast('eins'); toast('zwei') })
    expect(screen.getByText('eins')).toBeTruthy()
    expect(screen.getByText('zwei')).toBeTruthy()
  })
})

// toast diet, 17.11.2026: one undo pill at a time, and never more than MAX_TOASTS pills at all
describe('the stack stays short', () => {
  const exit = () => act(() => { vi.advanceTimersByTime(200) })

  it('a newer undo pill replaces the older one; an undo with its own kind stands beside it', () => {
    vi.useFakeTimers()
    render(<Overlays />)
    act(() => { undoToast('Schicht A geplant', () => {}) })
    act(() => { undoToast('Notfall Trupp 1 ausgelöst', () => {}, undefined, { kind: 'notfall' }) })
    act(() => { undoToast('Schicht B geplant', () => {}) })
    exit()
    expect(screen.queryByText('Schicht A geplant')).toBeNull()
    expect(screen.getByText('Schicht B geplant')).toBeTruthy()
    expect(screen.getByText('Notfall Trupp 1 ausgelöst')).toBeTruthy()
  })

  it(`caps the stack at ${MAX_TOASTS}: the oldest timed pill leaves, a sticky live job stays`, () => {
    vi.useFakeTimers()
    render(<Overlays />)
    let job = 0
    act(() => { job = toast('In der Warteschlange', { sticky: true }) })
    act(() => { for (const n of ['eins', 'zwei', 'drei']) toast(n) })
    exit()
    expect(document.querySelectorAll('.toast')).toHaveLength(MAX_TOASTS)
    expect(screen.getByText('In der Warteschlange')).toBeTruthy()
    expect(screen.queryByText('eins')).toBeNull()
    expect(screen.getByText('drei')).toBeTruthy()
    act(() => { dismissToast(job) })
  })

  it('leads with the glyph that names the act, in the one neutral tone', () => {
    render(<Overlays />)
    act(() => { undoToast('Foto entfernt', () => {}, undefined, { glyph: 'trash' }) })
    const pill = screen.getByText('Foto entfernt').closest('.toast') as HTMLElement
    expect(pill.className).toContain('toast-default')
    expect(pill.querySelector('use')?.getAttribute('href')).toContain('trash')
  })
})

// ONE message surface (25.09.2026): what goes away by itself SAYS so — a ✕ and a line that runs
// out with its time. What stays (a mode's instruction, a live status) has neither.
describe('a message says whether it goes away by itself', () => {
  const pillFor = (text: string) => screen.getByText(text).closest('.toast') as HTMLElement

  it('gives a timed message a ✕ and a line that runs for exactly its time', () => {
    render(<Overlays />)
    act(() => { toast('läuft ab', { duration: 4000 }) })
    const pill = pillFor('läuft ab')
    expect(pill.querySelector('.toast-x')).toBeTruthy()
    expect((pill.querySelector('.toast-life') as HTMLElement).style.animationDuration).toBe('4000ms')
  })

  it('gives a sticky message neither', () => {
    render(<Overlays />)
    let id = 0
    act(() => { id = toast('bleibt stehen', { sticky: true }) })
    const pill = pillFor('bleibt stehen')
    expect(pill.querySelector('.toast-x')).toBeNull()
    expect(pill.querySelector('.toast-life')).toBeNull()
    act(() => { dismissToast(id) })
  })

  it('starts the line again when an update resets the clock', () => {
    render(<Overlays />)
    let id = 0
    act(() => { id = toast('Stand läuft', { sticky: true }) })
    expect(pillFor('Stand läuft').querySelector('.toast-life')).toBeNull()
    act(() => { updateToast(id, 'Stand gesichert', { tone: 'success', duration: 3000 }) })
    expect((pillFor('Stand gesichert').querySelector('.toast-life') as HTMLElement).style.animationDuration).toBe('3000ms')
  })

  it('closes on its ✕', async () => {
    render(<Overlays />)
    act(() => { toast('mit eigenem ✕') })
    fireEvent.click(pillFor('mit eigenem ✕').querySelector('.toast-x')!)
    await waitFor(() => expect(screen.queryByText('mit eigenem ✕')).toBeNull())
  })
})

// sweep 30.10.2026 #23: the Atemschutz-Link shows no toasts at all — switched at the host
describe('a host without toasts (the Atemschutz-Link)', () => {
  it('shows none, clears what stood, and still asks its confirms', async () => {
    vi.useFakeTimers()
    const ended = vi.fn()
    const { rerender } = render(<Overlays />)
    act(() => { toast('stand schon da', { sticky: true, onDismiss: ended }) })
    rerender(<Overlays toasts={false} />)
    act(() => { vi.advanceTimersByTime(200) })
    expect(screen.queryByText('stand schon da')).toBeNull()
    expect(ended).toHaveBeenCalledTimes(1) // a toast that stood for a mode ends it
    act(() => { undoToast('Kontakt erfasst', () => {}) })
    expect(screen.queryByText('Kontakt erfasst')).toBeNull()
    let p!: Promise<boolean>
    act(() => { p = confirmDialog({ message: 'Trupp entfernen?', confirmLabel: 'Ja', cancelLabel: 'Nein' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Ja' }))
    await expect(p).resolves.toBe(true)
    rerender(<Overlays />)
    act(() => { toast('wieder da') })
    expect(screen.getByText('wieder da')).toBeTruthy()
  })
})

it('suppresses only passive connectivity notices offline and shows concurrent online failures once', () => {
  vi.useFakeTimers()
  render(<Overlays />)
  const text = 'Connectivity notice'
  act(() => { window.dispatchEvent(new Event('offline')); toast(text, { passiveConnectivity: true }) })
  expect(screen.queryByText(text)).toBeNull()
  act(() => { window.dispatchEvent(new Event('online')); toast(text, { passiveConnectivity: true }); toast(text, { passiveConnectivity: true }) })
  expect(screen.getAllByText(text)).toHaveLength(1)
  act(() => { toast(text); window.dispatchEvent(new Event('offline')); vi.advanceTimersByTime(200) })
  expect(screen.getAllByText(text)).toHaveLength(1)
  act(() => { window.dispatchEvent(new Event('online')) })
})
