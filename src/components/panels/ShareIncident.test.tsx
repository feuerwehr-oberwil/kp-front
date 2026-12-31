// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react'
import { ShareIncident } from './ShareIncident'
import { appConfig } from '../../config/appConfig'
import { createShareLink, fetchShareLink, revokeShareLink, type ShareLink } from '../../lib/viewLink'

// «Teilen» is ONE surface with TWO doors, and its tabs are the chooser — there is no menu in
// front of it any more (03.09.). What is worth pinning is what makes handing a link out safe
// rather than what it looks like:
//   1. Opening the surface never mints a link — only the button that says so does.
//   2. Wherever the address is shown, the sentence saying what it hands over is shown WITH it —
//      and it is the sentence of the door actually selected. It stands above «Link erstellen»
//      too, so it is read before the link exists (owner pick B2·55, 25.11.2026).
//   3. Revoking asks first, and only revokes on a yes.
//   4. Each door talks to its own link; switching never re-asks for one already fetched.
//   5. A closed Einsatz is never offered the Atemschutz door: that link is dead (404).
//   6. One «Ja» revokes – from every door, on either tab – and nothing is minted in its place.

vi.mock('../../lib/viewLink', async (orig) => ({
  ...(await orig<typeof import('../../lib/viewLink')>()),
  fetchShareLink: vi.fn(),
  createShareLink: vi.fn(),
  revokeShareLink: vi.fn(),
}))
// jsdom has no canvas, and the QR is decorative — the address below it is the real payload.
vi.mock('qrcode', () => ({ toDataURL: vi.fn(async () => 'data:image/png;base64,QQ==') }))

const nativeShare = vi.hoisted(() => vi.fn())
vi.mock('@capacitor/share', () => ({ Share: { share: nativeShare } }))

const confirmDialog = vi.fn()
vi.mock('../../lib/ui', () => ({ confirmDialog: (...a: unknown[]) => confirmDialog(...a), toast: vi.fn() }))

const C = appConfig.copy.preflight
const off = { enabled: false, token: null }
const on = { enabled: true, token: 'tok123', expires_at: '2027-03-29T10:00:00Z' }
const liveLede = C.shareLiveLede.replace('{date}', '29.03.2027')

beforeEach(() => {
  vi.mocked(fetchShareLink).mockReset().mockResolvedValue(off)
  vi.mocked(createShareLink).mockReset().mockResolvedValue(on)
  vi.mocked(revokeShareLink).mockReset().mockResolvedValue(off)
  confirmDialog.mockReset()
})
afterEach(() => { cleanup(); vi.unstubAllEnvs() })

describe('the phone’s own «Teilen» sheet', () => {
  beforeEach(() => { vi.mocked(fetchShareLink).mockResolvedValue(on); nativeShare.mockReset() })

  it('opens through the plugin in the Android app, whose web view has no navigator.share', async () => {
    vi.stubEnv('MODE', 'android')
    nativeShare.mockRejectedValue(new Error('Share canceled'))
    render(<ShareIncident incidentId="i1" />)
    fireEvent.click(await screen.findByText(C.shareSend))
    await waitFor(() => expect(nativeShare).toHaveBeenCalledWith({ url: expect.stringMatching(/\/l\/tok123$/) }))
  })

  it('is not offered in a browser without a share target', async () => {
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(/\/l\/tok123$/)
    expect(screen.queryByText(C.shareSend)).toBeNull()
  })
})

describe('«Einsatz · lesen»', () => {
  it('mints nothing on open: the address appears only after «Link erstellen»', async () => {
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(C.shareCreate)
    expect(createShareLink).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText(C.shareCreate))
    await waitFor(() => expect(screen.getByText(/\/l\/tok123$/)).toBeTruthy())
    expect(createShareLink).toHaveBeenCalledWith('i1', 'view')
  })

  it('shows what the link hands over wherever the address is shown', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(/\/l\/tok123$/)
    expect(screen.getByText(C.shareWarn)).toBeTruthy()
  })

  it('says what the link hands over before it exists, above «Link erstellen»', async () => {
    render(<ShareIncident incidentId="i1" />)
    const create = await screen.findByText(C.shareCreate)
    const warn = screen.getByText(C.shareWarn)
    expect(warn.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  // One line, before and after: the tab already says «lesen», so the lede carries what it does not –
  // no login, how long, and that it outlives the Abschluss. Before the link exists it also says
  // «bis du den Link aufhebst»: there is no «Link aufheben» button yet to say it. The long explanation (both audiences, both lifetimes) is in Hilfe · «Rapport & Abschluss».
  it('says in one line that it needs no login, when it ends and that it outlives the Abschluss, with a link and without', async () => {
    render(<ShareIncident incidentId="i1" />)
    const before = await screen.findByText(C.shareLede)
    expect(before.textContent).toMatch(/Login/)
    expect(before.textContent).toMatch(/Abschluss/)
    expect(before.textContent).toMatch(/90 Tage/)
    expect(before.textContent).toMatch(/aufhebst/)

    cleanup()
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    render(<ShareIncident incidentId="i1" />)
    const after = await screen.findByText(liveLede)
    expect(after.textContent).toMatch(/Abschluss/)
  })

  it('an ended link says when it ended, and one tap makes a new one', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue({ enabled: false, token: null, expires_at: '2026-12-01T10:00:00Z' })
    render(<ShareIncident incidentId="i1" />)
    expect(await screen.findByText(C.shareEnded.replace('{date}', '01.12.2026'))).toBeTruthy()
    fireEvent.click(screen.getByText(C.shareCreate))
    expect(await screen.findByText(liveLede)).toBeTruthy()
    expect(screen.queryByText(/01\.12\.2026/)).toBeNull()
  })

  it('a link that runs out while the sheet is open is no longer handed out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2027-03-29T09:58:00Z') })
    try {
      vi.mocked(fetchShareLink).mockResolvedValue(on)
      render(<ShareIncident incidentId="i1" />)
      await screen.findByText(/\/l\/tok123$/)
      await act(() => vi.advanceTimersByTimeAsync(180_000))
      expect(screen.queryByText(/\/l\/tok123$/)).toBeNull()
      expect(screen.getByText(C.shareCreate)).toBeTruthy()
    } finally { vi.useRealTimers() }
  })

  it('offers the full selected address when automatic copying fails', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    render(<ShareIncident incidentId="i1" />)
    const url = (await screen.findByText(/\/l\/tok123$/)).textContent
    fireEvent.click(screen.getByRole('button', { name: C.shareCopy }))
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: C.shareManualCopy })
    expect(input.value).toBe(url)
    expect(document.activeElement).toBe(input)
    expect(input.selectionEnd! - input.selectionStart!).toBe(input.value.length)
  })

  it('asks before revoking, and keeps the link when the answer is no', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    confirmDialog.mockResolvedValue(false)
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(/\/l\/tok123$/)

    fireEvent.click(screen.getByText(C.shareRevoke))
    await waitFor(() => expect(confirmDialog).toHaveBeenCalled())
    expect(revokeShareLink).not.toHaveBeenCalled()
    expect(screen.getByText(/\/l\/tok123$/)).toBeTruthy()

    confirmDialog.mockResolvedValue(true)
    fireEvent.click(screen.getByText(C.shareRevoke))
    await waitFor(() => expect(screen.getByText(C.shareCreate)).toBeTruthy())
    expect(revokeShareLink).toHaveBeenCalledWith('i1', 'view')
  })
})

// a CI budget: the first fetch waits a frame (afterPaint), and on a loaded CI runner the 1 s
// findBy default ran out before the address showed (locally it takes ~20–60 ms)
describe('clipboard feedback belongs to the latest press on the displayed link', { timeout: 10_000 }, () => {
  const writeText = vi.fn<(url: string) => Promise<void>>()
  beforeEach(() => {
    writeText.mockReset()
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    vi.mocked(fetchShareLink).mockImplementation(async (_id, kind) => ({ enabled: true, token: kind }))
  })
  afterEach(() => vi.unstubAllGlobals())

  async function open() {
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(/\/l\/view$/, undefined, { timeout: 5_000 })
  }
  const button = () => screen.getByRole('button', { name: C.shareCopy })
  function holdNextWrite() {
    let succeed!: () => void
    let fail!: () => void
    writeText.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      succeed = resolve
      fail = () => reject(new Error('copy failed'))
    }))
    fireEvent.click(button())
    return { succeed: () => act(async () => succeed()), fail: () => act(async () => fail()) }
  }

  it('keeps the new link selected after a late failure for the previous link', async () => {
    await open()
    const previous = holdNextWrite()
    fireEvent.click(screen.getByText(C.shareKindAtem))
    const current = holdNextWrite()
    await current.fail()
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: C.shareManualCopy })
    await previous.fail()
    expect(document.activeElement).toBe(field)
    expect(field.value).toMatch(/\/l\/atemschutz$/)
    expect(field.selectionStart).toBe(0)
    expect(field.selectionEnd).toBe(field.value.length)
  })

  it('retiring a link clears its success, including a write still in flight', async () => {
    await open()
    await holdNextWrite().succeed()
    expect(button().title).toBe(C.shareCopied)
    fireEvent.click(screen.getByText(C.shareKindAtem))
    expect(button().title).toBe(C.shareCopy)
    const previous = holdNextWrite()
    fireEvent.click(screen.getByText(C.shareKindFull))
    fireEvent.click(screen.getByText(C.shareKindAtem))
    await previous.succeed()
    expect(button().title).toBe(C.shareCopy)
  })

  it('keeps a repeated success visible for the full two seconds', async () => {
    await open()
    vi.useFakeTimers()
    try {
      await holdNextWrite().succeed()
      act(() => { vi.advanceTimersByTime(1500) })
      await holdNextWrite().succeed()
      act(() => { vi.advanceTimersByTime(500) })
      expect(button().title).toBe(C.shareCopied)
      act(() => { vi.advanceTimersByTime(1500) })
      expect(button().title).toBe(C.shareCopy)
    } finally { vi.useRealTimers() }
  })

  it('ignores an earlier failure after the latest copy of the same link succeeded', async () => {
    await open()
    const first = holdNextWrite()
    const second = holdNextWrite()
    await second.succeed()
    await first.fail()
    expect(button().title).toBe(C.shareCopied)
    expect(screen.queryByRole('textbox', { name: C.shareManualCopy })).toBeNull()
  })
})

describe('… und «Trupps · bedienen»', () => {
  it('opens on the door the entry point meant, with that door’s sentences', async () => {
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" />)
    await screen.findByText(C.shareAsLede)
    // the question leaves a frame after the mount, and the lede can stand before it: the sheet
    // keeps the room of the create layout while it asks, unless a link ran last time (lastHeard,
    // module state that an earlier test may have set either way)
    await waitFor(() => expect(fetchShareLink).toHaveBeenCalledWith('i1', 'atemschutz'))
    // ⚠️ the read-only link's warning must not be the one standing over an operable board
    expect(screen.queryByText(C.shareLede)).toBeNull()
  })

  it('mints the Atemschutz link, not the view link, from that side of the switch', async () => {
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(C.shareCreate)

    fireEvent.click(screen.getByText(C.shareKindAtem))
    await screen.findByText(C.shareAsLede)
    fireEvent.click(screen.getByText(C.shareCreate))

    await waitFor(() => expect(screen.getByText(C.shareAsWarn)).toBeTruthy())
    expect(createShareLink).toHaveBeenCalledWith('i1', 'atemschutz')
    expect(createShareLink).not.toHaveBeenCalledWith('i1', 'view')
  })

  // Switching must be instant in BOTH directions — a «noch keiner» flash over a link that exists
  // is how somebody mints a second one by mistake. Both doors are fetched once, on mount, and
  // no switch adds a call.
  it('remembers each door’s state instead of re-asking', async () => {
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(C.shareLede)
    // the mount's two questions are out before the first switch (see «opens on the door …»)
    await waitFor(() => expect(fetchShareLink).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByText(C.shareKindAtem))
    await screen.findByText(C.shareAsLede)
    fireEvent.click(screen.getByText(C.shareKindFull))
    await screen.findByText(C.shareLede)
    expect(vi.mocked(fetchShareLink).mock.calls).toEqual([['i1', 'view'], ['i1', 'atemschutz']])
  })

  /* ⚠️ The flash from the field (04.09.): the first switch swapped in a door nothing had been
   * asked about yet, so the sheet drew the whole «Link erstellen» block over a link that existed
   * and jumped to the QR a moment later. Beyond the ugliness, the button standing there MINTS —
   * a fast thumb in that window rotates an address somebody had already been given. */
  it('never falls back to «Link erstellen» when switching to a door that has one', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(/\/l\/tok123$/)

    fireEvent.click(screen.getByText(C.shareKindAtem))
    expect(screen.getByText(C.shareAsLiveLede)).toBeTruthy()
    expect(screen.queryByText(C.shareCreate)).toBeNull()
    expect(createShareLink).not.toHaveBeenCalled()
  })

  /* ⚠️ …and the same trap through the OTHER door (04.09., field report): the sheet was reopened
   * and stood on «Link erstellen» although a link existed; creating again then produced the QR.
   * The mount fetch swallowed every rejection in a bare `.catch(() => {})`, so a door whose GET
   * failed kept an undefined cache entry — «nicht gefragt» forever, and the sheet either sat on
   * «wird geladen» or dropped to the create layout. Nothing about a failed GET says there is no
   * link, so neither layout may be drawn: the failure is stated and the question offered again. */
  it('never offers «Link erstellen» when the state could not be loaded at all', async () => {
    vi.mocked(fetchShareLink).mockRejectedValue(new Error('offline'))
    render(<ShareIncident incidentId="i1" />)

    await screen.findByText(C.shareLoadFailed)
    expect(screen.queryByText(C.shareCreate)).toBeNull()
    // …and it does not sit on the spinner either: that state promises an answer is coming
    expect(screen.queryByText(C.shareLoading)).toBeNull()
    expect(createShareLink).not.toHaveBeenCalled()
  })

  it('asks again from inside the message, and shows the link that was there all along', async () => {
    vi.mocked(fetchShareLink).mockRejectedValue(new Error('offline'))
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(C.shareLoadFailed)

    vi.mocked(fetchShareLink).mockResolvedValue(on)
    const box = screen.getByText(C.shareLoadFailed).closest<HTMLElement>('.form-warn')!
    fireEvent.click(within(box).getByRole('button', { name: appConfig.copy.capture.retry }))

    await screen.findByText(/\/l\/tok123$/)
    // the failure leaves no trace once an answer lands
    expect(screen.queryByText(C.shareLoadFailed)).toBeNull()
    expect(createShareLink).not.toHaveBeenCalled()
  })

  // One door failing must not take the other one's answer down with it — they are separate
  // requests and the tabs are how somebody gets to the one that did work.
  it('keeps a door that loaded when the other one’s request failed', async () => {
    vi.mocked(fetchShareLink).mockImplementation(async (_id, kind) => {
      if (kind === 'atemschutz') throw new Error('offline')
      return on
    })
    render(<ShareIncident incidentId="i1" />)
    await screen.findByText(/\/l\/tok123$/)

    fireEvent.click(screen.getByText(C.shareKindAtem))
    expect(screen.getByText(C.shareLoadFailed)).toBeTruthy()
    fireEvent.click(screen.getByText(C.shareKindFull))
    expect(screen.getByText(/\/l\/tok123$/)).toBeTruthy()
  })

  it('offers nothing to press while a door’s state is still unknown', async () => {
    let answer!: (l: ShareLink) => void
    vi.mocked(fetchShareLink).mockReturnValue(new Promise<ShareLink>((r) => { answer = r }))
    render(<ShareIncident incidentId="i-new" />)
    // «noch nicht gefragt» is not «gibt es keinen»: no mint button, no address, no claim either way
    expect(screen.getByText(C.shareLoading)).toBeTruthy()
    expect(screen.queryByText(C.shareCreate)).toBeNull()
    // the sentences keep their room only (22.12.2026): unseen, and out of reach
    expect(screen.getByText(C.shareLede).closest('[inert]')).not.toBeNull()

    answer(off)
    await screen.findByText(C.shareCreate)
    expect(document.querySelector('[inert]')).toBeNull()
  })

  it('waits in the size of the link where one was running last time', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    const first = render(<ShareIncident incidentId="i-known" />)
    await screen.findByText(/\/l\/tok123$/)
    first.unmount()

    vi.mocked(fetchShareLink).mockReturnValue(new Promise<ShareLink>(() => {}))
    render(<ShareIncident incidentId="i-known" />)
    expect(screen.getByText(C.shareLede).closest('[inert]')).not.toBeNull()
    // its room, never its address: another device may have revoked it since
    expect(screen.queryByText(/\/l\/tok123$/)).toBeNull()
  })
})

// The Atemschutz link dies with the Einsatz — a closed incident answers 404 — while the
// read-only one is precisely the one somebody comes back for days later. So after the Abschluss
// the sheet has one door, and it must not show a chooser leading to an address that never worked.
describe('nach dem Abschluss', () => {
  it('offers the read-only link alone, with no choice left to make', async () => {
    render(<ShareIncident incidentId="i1" archived />)
    await screen.findByText(C.shareLede)
    expect(screen.queryByText(C.shareKindAtem)).toBeNull()
    expect(screen.queryByText(C.shareKindFull)).toBeNull()
    // the doors are asked in one go, a frame after the mount (see «opens on the door …»)
    await waitFor(() => expect(fetchShareLink).toHaveBeenCalledWith('i1', 'view'))
    expect(fetchShareLink).not.toHaveBeenCalledWith('i1', 'atemschutz')
  })

  it('falls back to the read-only link even for a door that meant the Atemschutz one', async () => {
    // the QR beside the bell hands over `initialKind`; on a closed Einsatz there would be no
    // tabs to get back off a dead surface
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" archived />)
    await screen.findByText(C.shareLede)
    // once the question is out: before it, «not asked for the Atemschutz link» is true of any sheet
    await waitFor(() => expect(fetchShareLink).toHaveBeenCalledWith('i1', 'view'))
    expect(fetchShareLink).not.toHaveBeenCalledWith('i1', 'atemschutz')
  })
})

// ONE TAP (18.09.2026). The QR beside the Atemschutz bell is pressed with the other phone
// already held out: pressing it IS the decision, so the sheet mints instead of asking «Link
// erstellen?» a second time. The guards matter more than the mint — a door that mints on its own
// must not mint twice, must not mint the OTHER door's link, and must not mint over a question
// that was never answered.
describe('«Nur Atemschutz» aus dem QR — ein Tipp', () => {
  it('mints the Atemschutz link on open and shows its address, with nothing left to press', async () => {
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" autoCreate />)
    await screen.findByText(/\/l\/tok123$/)
    expect(createShareLink).toHaveBeenCalledTimes(1)
    expect(createShareLink).toHaveBeenCalledWith('i1', 'atemschutz')
    expect(screen.queryByText(C.shareCreate)).toBeNull()
  })

  // the sheet opened on a loading line, grew to the question and grew again to the QR (22.12.2026)
  it('waits in the size of the link, not on a question it answers itself', async () => {
    let made!: (l: ShareLink) => void
    vi.mocked(createShareLink).mockReturnValue(new Promise<ShareLink>((r) => { made = r }))
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" autoCreate />)
    await waitFor(() => expect(createShareLink).toHaveBeenCalled())
    expect(screen.getByText(C.shareLoading)).toBeTruthy()
    expect(screen.queryByText(C.shareCreate)).toBeNull()
    expect(screen.getByText(C.shareAsWarn).closest('[inert]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: C.shareRevoke })).toBeNull()

    made(on)
    await screen.findByRole('button', { name: C.shareRevoke })
    expect(document.querySelector('[inert]')).toBeNull()
  })

  it('leaves a link that already exists alone', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" autoCreate />)
    await screen.findByText(/\/l\/tok123$/)
    expect(createShareLink).not.toHaveBeenCalled()
  })

  it('never restores a receipt from a poll that finishes after revocation', async () => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" autoCreate />)
    const revoke = await screen.findByRole('button', { name: C.shareRevoke })
    expect(screen.getByText(appConfig.copy.atemschutz.handoverWaiting)).toBeTruthy()
    await act(async () => {}) // the watch listens for «online» from here
    let answer!: (link: ShareLink) => void
    vi.mocked(fetchShareLink).mockReturnValueOnce(new Promise<ShareLink>((resolve) => { answer = resolve }))
    fireEvent(window, new Event('online'))
    expect(fetchShareLink).toHaveBeenCalledTimes(3)
    confirmDialog.mockResolvedValueOnce(true)
    fireEvent.click(revoke)
    await screen.findByText(C.shareCreate)
    await act(async () => { answer({ ...on, confirmed_at: '2026-12-21T12:30:00Z' }) })
    expect(screen.getByText(C.shareCreate)).toBeTruthy()
    expect(screen.queryByText(appConfig.copy.atemschutz.handoverStatus)).toBeNull()
    expect(createShareLink).not.toHaveBeenCalled()
  })

  it('mints nothing when the question came back unanswered', async () => {
    vi.mocked(fetchShareLink).mockRejectedValue(new Error('offline'))
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" autoCreate />)
    await screen.findByText(C.shareLoadFailed)
    expect(createShareLink).not.toHaveBeenCalled()
  })

  it('mints nothing for the OTHER door, and re-mints nothing after a revoke', async () => {
    confirmDialog.mockResolvedValue(true)
    render(<ShareIncident incidentId="i1" initialKind="atemschutz" autoCreate />)
    await screen.findByText(/\/l\/tok123$/)
    // the read-only tab is a decision of its own — it keeps its «Link erstellen»
    fireEvent.click(screen.getByText(C.shareKindFull))
    await screen.findByText(C.shareCreate)
    expect(createShareLink).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByText(C.shareKindAtem))
    await screen.findByText(C.shareRevoke)
    fireEvent.click(screen.getByText(C.shareRevoke))
    await waitFor(() => expect(screen.getByText(C.shareCreate)).toBeTruthy())
    expect(createShareLink).toHaveBeenCalledTimes(1)
  })
})

// Owner, 16.11.2026: «Link aufheben + the confirmation and nothing happened», a second round then
// worked – and, asked which door: «check all of them and ensure that we always just need one
// confirmation». It was the QR door: the link was ALREADY running when it opened the sheet, so the
// sheet never minted, the one-tap mint stayed armed, and the revoke's «no link» answer fired it.
// Every door × kind it offers, with the props that door passes (WorkspaceSheets, ReportPreflight):
// a running link, «Link aufheben» once, «Ja» once → no link, and nothing minted in its place.
describe('«Link aufheben» – one confirmation from every door', () => {
  const doors = [
    // `opens` = the tab the door lands on; the other one is reached by switching
    { door: 'Einsatzkopf «Teilen»', opens: 'view', props: { initialKind: 'view' } },
    { door: 'QR «Trupps teilen»', opens: 'atemschutz', props: { initialKind: 'atemschutz', autoCreate: true } },
    { door: 'Rapport «Weitergeben»', opens: 'view', props: {} },
  ] as const
  const kinds = [
    { kind: 'view', tab: C.shareKindFull, lede: C.shareLede },
    { kind: 'atemschutz', tab: C.shareKindAtem, lede: C.shareAsLede },
  ] as const

  it.each(doors.flatMap((d) => kinds.map((k) => ({ ...d, ...k }))))('$door · $kind', async ({ props, opens, kind, tab, lede }) => {
    vi.mocked(fetchShareLink).mockResolvedValue(on)
    confirmDialog.mockResolvedValue(true)
    render(<ShareIncident incidentId="i1" {...props} />)
    await screen.findByRole('button', { name: C.shareRevoke })
    if (opens !== kind) fireEvent.click(screen.getByText(tab))

    fireEvent.click(await screen.findByRole('button', { name: C.shareRevoke }))
    await screen.findByText(C.shareCreate)
    expect(screen.getByText(lede)).toBeTruthy()
    expect(confirmDialog).toHaveBeenCalledTimes(1)
    expect(revokeShareLink).toHaveBeenCalledTimes(1)
    expect(revokeShareLink).toHaveBeenCalledWith('i1', kind)
    expect(createShareLink).not.toHaveBeenCalled()
  })
})
