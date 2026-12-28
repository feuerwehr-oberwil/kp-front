// What other apps shared into this one (lib/native/features · Inbox) reaches the Verlauf. A share
// whose sheet named THIS Einsatz becomes a row by itself; any other – another Einsatz, a recording
// that needs its start time – opens «Neuer Eintrag» with everything in it, and the person decides.
// It leaves the phone's box only once its row and all its files are stored here or with the server.
import { useCallback, useEffect, useRef, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { classifyPick, validateFileImport } from '../audioImport'
import { mintLocalThumb } from '../mediaUrl'
import { rememberPhotoGeo } from '../photoGeo'
import { deviceAheadMs } from '../serverClock'
import { toast } from '../ui'
import { has, Inbox, nativeFile, type Shared } from './features'
import { sharedRowId } from './sharedRowId'
import type { JournalDraft } from '../../components/JournalComposer'
import type { TimelineEvent } from '../../types'

/** Was the row of a share written? `unstored`: yes, but the phone could not store all of it. */
export type SharedWritten = boolean | 'unstored'
export interface SharedDraft { id: string; note: string; files: File[] }

/** The Einsatz a person filed the row `rowId` of a share in, while the share is still in the box: it
 *  is completed there only, whatever Einsatz it names. */
const filedKey = (rowId: string) => `kp-front-shared-filed-${rowId}`
/** Without localStorage nothing is noted, and the share is filed like one nobody touched. */
function filedIn(id: string) {
  try { return localStorage.getItem(filedKey(sharedRowId(id))) } catch { return null }
}
function forgetFiled(id: string) {
  try { localStorage.removeItem(filedKey(sharedRowId(id))) } catch { /* nothing was noted either */ }
}
async function takeOut(id: string) {
  await Inbox.remove({ ids: [id] })
  forgetFiled(id)
}

export function useSharedIn({ incidentId, title, canWrite, loaded, addJournal, rowOf, completeRow, openComposer }: {
  incidentId: string; title: string
  /** this session writes the Verlauf */
  canWrite: boolean
  /** the Verlauf is here (useJournal · loaded): before that `rowOf` cannot say that a row is written */
  loaded: boolean
  addJournal: (draft: JournalDraft, at: string, photos: readonly File[]) => Promise<{ stored: () => Promise<boolean> }>
  /** this row, when the Verlauf holds it */
  rowOf: (id: string) => TimelineEvent | undefined
  /** queue the files such a row still misses (lib/useRowMediaUpload); true = all of it is stored */
  completeRow: (row: TimelineEvent, photos: readonly File[], documents: readonly File[], edited: boolean) => Promise<boolean>
  openComposer: () => void
}) {
  const on = has('Inbox') && canWrite && loaded
  /** what «Neuer Eintrag» starts with, until its row is written or it is deleted */
  const [draft, setDraft] = useState<SharedDraft | null>(null)
  const latest = useRef({ addJournal, rowOf, completeRow, openComposer })
  useEffect(() => { latest.current = { addJournal, rowOf, completeRow, openComposer } })
  /** …and its id */
  const open = useRef<string | null>(null)
  /** taken up in this session: a share left in the box is offered again at the next start only */
  const seen = useRef(new Set<string>())

  useEffect(() => {
    if (!on) return
    let gone = false, busy = false, again = false
    /** false = the Einsatz was left meanwhile: nothing is written, and the share stays in the box */
    const write = async (share: Shared, files: File[]) => {
      // the share's own number: iOS can stop the app after the row and before the box is emptied
      const rowId = sharedRowId(share.id)
      const photos = files.filter((f) => classifyPick(f) === 'photo')
      const urls = photos.map((f) => URL.createObjectURL(f))
      await Promise.all(photos.flatMap((f, i) => [mintLocalThumb(urls[i], f), rememberPhotoGeo(urls[i], f)]))
      if (gone) { urls.forEach((url) => URL.revokeObjectURL(url)); return false }
      const documents = files.filter((f) => classifyPick(f) === 'file')
      const row = await latest.current.addJournal({
        rowId, text: share.note ?? '', photoUrls: urls.length ? urls : undefined, files: documents.length ? documents : undefined,
      }, new Date(share.at - deviceAheadMs()).toISOString(), photos)
      // the box is its only safe copy until then; the next start completes the row from it
      if (!await row.stored()) { toast(appConfig.copy.journal.sharedKept, { icon: 'clock' }); return true }
      await takeOut(share.id)
      toast(appConfig.copy.journal.sharedIn, { icon: 'check', tone: 'success' })
      return true
    }
    const look = async () => {
      if (busy) { again = true; return }
      busy = true
      // not taken – the Einsatz was left, or a file could not be read (then the others go on): the
      // next look tries it again
      const missed: string[] = []
      const say = () => toast(appConfig.copy.journal.sharedFailed, { icon: 'warn', tone: 'fail' })
      try {
        const { items } = await Inbox.list()
        for (const share of items.filter((s) => !seen.current.has(s.id))) {
          if (gone) return
          seen.current.add(share.id)
          if ((filedIn(share.id) ?? incidentId) !== incidentId) continue
          try {
            const files = await Promise.all(share.files.map(nativeFile))
            if (gone) { missed.push(share.id); return }
            const fits = files.every((f) => classifyPick(f) === 'photo' || (classifyPick(f) === 'file' && validateFileImport(f).ok))
            // the app ended between the row and the box, maybe before the row's files were queued
            const written = latest.current.rowOf(sharedRowId(share.id))
            if (written) {
              const stored = await latest.current.completeRow(written, files.filter((f) => classifyPick(f) === 'photo'),
                files.filter((f) => classifyPick(f) === 'file' && validateFileImport(f).ok), share.incident !== incidentId || !fits)
              if (stored) await takeOut(share.id)
              continue
            }
            if (share.incident === incidentId && fits) { if (!await write(share, files)) { missed.push(share.id); return } }
            else { open.current = share.id; setDraft({ id: share.id, note: share.note ?? '', files }); latest.current.openComposer(); return }
          } catch { missed.push(share.id); say() }
        }
      } catch {
        say()
      } finally {
        for (const id of missed) seen.current.delete(id)
        busy = false
        if (again && !gone) { again = false; void look() }
      }
    }
    void look()
    const listener = Inbox.addListener('shared', () => void look())
    return () => { gone = true; void listener.then((l) => l.remove()) }
  }, [on, incidentId])

  // the share sheet names the Einsatz that is open here
  useEffect(() => {
    if (!on || !Inbox.expect) return
    void Inbox.expect({ incident: incidentId, name: title }).catch(() => undefined)
    return () => { void Inbox.expect?.({}).catch(() => undefined) }
  }, [on, incidentId, title])

  /** The sheet that held it is closed: `written` = the row of share `id` exists (another one may
   *  have come in while it was being written, and stays). Without a row the share stays
   *  what «Neuer Eintrag» starts with: the kept draft holds its text, and a row written from that
   *  later must empty the box too, or the next start offers it a second time. `unstored`: it is not
   *  offered again, and stays in the box for the next start to complete its row. */
  const settle = useCallback((written: SharedWritten, id = open.current) => {
    if (!id) return
    const close = () => { if (open.current === id) { open.current = null; setDraft(null) } }
    const remove = () => {
      close()
      void takeOut(id).catch(() => undefined)
    }
    if (written === 'unstored') { close(); toast(appConfig.copy.journal.sharedKept, { icon: 'clock' }) }
    else if (written) remove()
    else {
      forgetFiled(id)
      toast(appConfig.copy.journal.sharedKept, { icon: 'clock', action: { label: appConfig.copy.delete, onClick: remove } })
    }
  }, [])
  /** A person files the row of a share here: called before the row is written. */
  const filing = useCallback((rowId: string) => {
    try { localStorage.setItem(filedKey(rowId), incidentId) } catch { /* no room: the row is filed all the same */ }
  }, [incidentId])
  return { draft, settle, filing }
}

/** Shared while no Einsatz is open here: it waits, and the app says so. */
export function useSharedWaiting(none: boolean) {
  useEffect(() => {
    if (!none || !has('Inbox')) return
    const look = async () => {
      const { items } = await Inbox.list()
      if (items.length) toast(appConfig.copy.journal.sharedWaiting, { icon: 'clock' })
    }
    void look().catch(() => undefined)
    const listener = Inbox.addListener('shared', () => void look().catch(() => undefined))
    return () => { void listener.then((l) => l.remove()) }
  }, [none])
}
