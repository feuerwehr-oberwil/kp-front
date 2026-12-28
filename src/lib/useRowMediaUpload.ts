import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { appConfig } from '../config/appConfig'
import type { ReportAttachment, TimelineEvent } from '../types'
import type { Dropper, UndoDomain } from './undoTimeline'
import { recordKey, type RecordKey } from './undoKeys'
import type { MediaQueueApi } from './useMediaQueue'
import { prepareUploadImage } from './imagePrep'
import { isMediaQueueDurable, isReceipt, listMediaQueue } from './mediaQueue'
import { mintLocalThumb } from './mediaUrl'
import { newId } from './ids'
import { holdCapture } from './tabLock'
import { REPORT_COALESCE_MS } from './reportUndo'
import { serverNowIso } from './serverClock'
import { rowPhotos, type PhotoSlot } from './verlauf'

interface Args {
  incidentId: string
  /** this session may write the record domains (IncidentWorkspace · canWriteRecord) */
  canWriteRecord: boolean
  media: MediaQueueApi
  swapPhoto: (id: string, from: string, to: string, place?: PhotoSlot) => void
  attachments: ReportAttachment[]
  setAttachments: Dispatch<SetStateAction<ReportAttachment[]>>
  emit: (op: string, payload?: Record<string, unknown>) => void
  /** ⚠️ The REF OBJECT, not its value: the workspace assigns the timeline's one-shot pusher to it
   *  much further down its render, after this hook has run. */
  rememberOneShotRef: MutableRefObject<(domain: UndoDomain, label: string, restore: () => void, reapply: () => void, touches: () => readonly RecordKey[] | null, rows?: 'silent') => Dropper>
  /** …and the Bildlegende's standing fold window, which the workspace's remote hydrate resets */
  lastCaptionStepRef: MutableRefObject<{ key: string; at: number; from: string | undefined; drop: () => void } | null>
}

const photoUploadId = (rowId: string, slot: number) => `${rowId}-${slot}`

/**
 * The media a Verlauf row carries and the Rapport-Beilagen, lifted out of IncidentWorkspace
 * (23.09.2026): a row's photo / Sprachnotiz goes into the durable media queue and from there to
 * the server (its receipt swaps the session blob: URL for the server's), and the Beilagen's add /
 * caption / remove, each one step on the one timeline (a typed caption folds into ONE) and the
 * remove confirm-with-undo.
 *
 * The callbacks' deps include the two ref OBJECTS, which arrive as arguments — stable identities,
 * so nothing re-memoizes. Journal media and Rapport-Beilagen alike enter the durable media queue
 * BEFORE upload. A Beilage's URL swap never recreates a deleted row; kept undo values learn the
 * uploaded URL too.
 */
export function useRowMediaUpload({
  incidentId, canWriteRecord, media, swapPhoto, attachments, setAttachments, emit,
  rememberOneShotRef, lastCaptionStepRef,
}: Args) {
  /**
   * Hand ONE capture of a Verlauf row (a photo of the row's list, or its in-app Sprachnotiz) to
   * the durable media queue, then ask the queue to send it. The upload lands as a receipt, and the
   * receipt links the server URL into the row (useMediaOutbox · linkUploaded), by value: a row
   * with three photos keeps the other two.
   * ⚠️ The bytes are stored BEFORE the upload (hunt 24.11.2026, offline-sync F2). They used to be
   * queued only when the upload failed, so for the whole upload – up to five minutes on a weak
   * link – the capture lived in page memory alone, and a tab killed meanwhile kept the row
   * without its picture or voice memo while the badge said «gespeichert».
   * `slot` is the photo's place in the row as captured (mediaQueue · slot). Row and slot name the
   * upload, so a picture queued a second time (`completeRow`) is the same file for the server.
   * Resolves whether the device holds its bytes until the upload.
   */
  const queueRowCapture = useCallback((rowId: string, localUrl: string, kind: 'photo' | 'audio', slot?: number, file?: File) => holdCapture(incidentId, async () => {
    if (!canWriteRecord) return false
    let blob: Blob | null
    try {
      // A picker already handed us the bytes. Only a URL-only draft needs a lookup.
      blob = file ?? await (await fetch(localUrl)).blob()
      if (kind === 'photo') blob = await prepareUploadImage(blob)
      // A decoder may pass the original through. Snapshot a picker-backed file while its
      // provider is available, so an unreadable file becomes a failed row here.
      if (blob instanceof File) blob = new Blob([await blob.arrayBuffer()], { type: blob.type })
    } catch { blob = null }
    // a photo is keyed by its own blob: URL — a row-wide key made each photo of a multi-photo row
    // evict the previous one; a Sprachnotiz is one per row (mediaQueue · mediaQueueId)
    const stored = await media.enqueue(rowId, kind, blob, `${kind}-${rowId}`, serverNowIso(), kind === 'photo' ? localUrl : undefined, undefined, slot == null ? undefined : photoUploadId(rowId, slot), slot)
    void media.flush()
    return stored && blob !== null
  }), [incidentId, canWriteRecord, media])
  /** picture `slot` of the row's list */
  const uploadPhotoForRow = useCallback((rowId: string, localUrl: string, slot: number, file?: File) => queueRowCapture(rowId, localUrl, 'photo', slot, file), [queueRowCapture])
  /** the row's in-app Sprachnotiz */
  const uploadAudioForRow = useCallback((rowId: string, localUrl: string) => queueRowCapture(rowId, localUrl, 'audio'), [queueRowCapture])

  /** Queue what a written row still misses of its `photos` and `documents`: the app can end after the
   *  row is stored and before its files are. `edited`: a person finished the entry and may have taken
   *  files out of it, so nothing is filed when the row's own count (`shared`) differs from the share's;
   *  a row without that count gets them only while it has none. Resolves whether the device or the
   *  server holds all of them. */
  const completeRow = useCallback((row: TimelineEvent, photos: readonly File[], documents: readonly File[], edited: boolean) => holdCapture(incidentId, async () => {
    if (!canWriteRecord) return false
    const queued = (await listMediaQueue(incidentId)).filter((i) => i.rowId === row.id)
    const receipts = new Set(queued.filter(isReceipt).map((i) => i.url))
    const linked = rowPhotos(row).filter((url) => !url.startsWith('blob:') && !receipts.has(url)).length
    const held = () => isMediaQueueDurable(incidentId) && queued.every((i) => isReceipt(i) || i.blob instanceof Blob)
    let stored = true
    // counts that match the share: nothing was taken out, and the missing slots are known
    const said = row.shared
    if (said ? said.photos !== photos.length || said.files !== documents.length : edited && (queued.length || linked || row.files?.length)) {
      const filed = queued.filter((i) => i.kind === 'file').length + (row.files ?? []).filter((f) => !f.url.startsWith('blob:') && !receipts.has(f.url)).length
      return held() && (!said || (queued.filter((i) => i.kind === 'photo').length + linked >= said.photos && filed >= said.files))
    }
    if (documents.length && !row.files?.length && !queued.some((i) => i.kind === 'file')) {
      stored = await media.enqueueFiles(row.id, documents.map((file) => ({ file, url: URL.createObjectURL(file) })), serverNowIso())
    }
    const missing = [...photos.entries()].filter(([slot]) => !queued.some((i) => i.kind === 'photo' && i.slot === slot))
    if (missing.length <= linked) return stored && held()
    const captures = missing.map(([slot, file]) => ({ slot, file, url: URL.createObjectURL(file) }))
    await Promise.all(captures.map(({ url, file }) => mintLocalThumb(url, file)))
    // some are linked, and which ones only the server knows: those show once their upload answered
    if (!linked) for (const { url, slot } of captures) swapPhoto(row.id, '', url, { slot })
    const taken = await Promise.all(captures.map(({ url, slot, file }) => queueRowCapture(row.id, url, 'photo', slot, file)))
    return stored && taken.every(Boolean) && held()
  }), [incidentId, canWriteRecord, media, swapPhoto, queueRowCapture])

  /**
   * Rapport-Beilagen: add one or more photos that belong to the REPORT (an ID document, a damage
   * close-up). The row appears immediately with a local blob: URL and swaps to the server URL when
   * the upload lands — same shape as a journal photo, so an offline KP can still assemble the
   * Rapport and the picture catches up. A failed upload leaves the blob: row, and the preflight
   * says «noch nicht hochgeladen» beside it rather than pretending it will print.
   */
  /** what the list says right now, for the handlers that have to read a row before changing it */
  const attachmentsRef = useRef(attachments); attachmentsRef.current = attachments
  const keptAttachments = useRef(new Map<string, { row: ReportAttachment }>())
  const swapAttachmentMedia = useCallback((id: string, url: string) => {
    const kept = keptAttachments.current.get(id)
    if (kept) kept.row = { ...kept.row, url }
    setAttachments((list) => list.map((a) => (a.id === id ? { ...a, url } : a)))
  }, [setAttachments])
  const addAttachments = useCallback((files: File[]) => {
    if (!canWriteRecord) return
    const at = serverNowIso()
    for (const file of files) {
      const id = newId('att')
      const localUrl = URL.createObjectURL(file)
      void holdCapture(incidentId, async () => {
        // the Beilagen list shows a session thumbnail, never the camera file (lib/mediaUrl) —
        // minted before the row appears, so the chip never renders without one
        await mintLocalThumb(localUrl, file)
        const blob = await prepareUploadImage(file)
        const kept: { row: ReportAttachment } = { row: { id, url: localUrl, at } }
        keptAttachments.current.set(id, kept)
        setAttachments((list) => [...list, kept.row])
        emit('report.attachment.add', { id })
        // ↶ takes the Beilage off again. ⚠️ The box, not a captured row: the upload swaps this
        // row's `blob:` URL for the server one a moment later, and a ↷ that put the local URL
        // back would restore a picture that exists on no other device and after no reload.
        rememberOneShotRef.current(
          'rapport', appConfig.copy.preflight.attachmentAdded,
          () => setAttachments((list) => { const cur = list.find((a) => a.id === id); if (cur) kept.row = cur; return list.filter((a) => a.id !== id) }),
          () => setAttachments((list) => (list.some((a) => a.id === id) ? list : [...list, kept.row])),
          () => [recordKey('attachments', id)],
          // a Beilage writes no Verlauf row, so neither does taking it back (D6, 26.09.2026)
          'silent',
        )
        // Persist the actual prepared bytes before attempting the network. An upload failure
        // used to leave ONLY a blob: URL, so a reload destroyed the Rapport's only picture.
        // The shared status reports pending/error/storage, and the queue retries on reconnect.
        await media.enqueue(id, 'photo', blob, file.name || 'beilage.jpg', at, localUrl, 'attachment')
        void media.flush()
      })
    }
  }, [incidentId, canWriteRecord, media, setAttachments, emit, rememberOneShotRef])
  const captionAttachment = useCallback((id: string, caption: string) => {
    if (!canWriteRecord) return
    // Stored AS TYPED. `.trim()` here ran on every keystroke, so the space you pressed was
    // deleted before the next letter arrived — «Ausweis Lenker» came out «AusweisLenker» and a
    // trailing space was impossible. Trimming belongs where the caption is USED (the print
    // payload), not where it is being written.
    const key = `caption:${id}`
    const now = Date.now()
    const prev = lastCaptionStepRef.current
    // still the same Bildlegende, still being typed: take the standing step off the timeline and
    // put back a wider one, so ↶ gives the caption the operator started from — not one letter.
    const folding = prev?.key === key && now - prev.at <= REPORT_COALESCE_MS
    const from = folding ? prev.from : attachmentsRef.current.find((a) => a.id === id)?.caption
    if (folding) prev.drop()
    const to = caption || undefined
    setAttachments((list) => list.map((a) => (a.id === id ? { ...a, caption: to } : a)))
    const drop = rememberOneShotRef.current(
      'rapport', appConfig.copy.preflight.attachmentCaptioned,
      () => setAttachments((list) => list.map((a) => (a.id === id ? { ...a, caption: from } : a))),
      () => setAttachments((list) => list.map((a) => (a.id === id ? { ...a, caption: to } : a))),
      () => [recordKey('attachments', id)],
      'silent',
    )
    lastCaptionStepRef.current = { key, at: now, from, drop }
  }, [canWriteRecord, setAttachments, rememberOneShotRef, lastCaptionStepRef])
  const removeAttachment = useCallback((id: string) => {
    if (!canWriteRecord) return
    // a one-shot on the ↶ timeline: the picture and its Bildlegende come back at the index they
    // stood at
    const index = attachmentsRef.current.findIndex((a) => a.id === id)
    const row = attachmentsRef.current[index]
    if (!row) return
    setAttachments((list) => list.filter((a) => a.id !== id))
    emit('report.attachment.remove', { id })
    const kept = keptAttachments.current.get(id) ?? { row }
    kept.row = row
    keptAttachments.current.set(id, kept)
    const restore = () => setAttachments((list) => (list.some((a) => a.id === id) ? list : [...list.slice(0, index), kept.row, ...list.slice(index)]))
    // the header's ↶ brings it back (no toast, owner pick 28, 17.11.2026)
    rememberOneShotRef.current(
      'rapport', appConfig.copy.preflight.attachmentRemoved,
      restore, () => setAttachments((list) => list.filter((a) => a.id !== id)),
      () => [recordKey('attachments', id)],
      'silent',
    )
  }, [canWriteRecord, setAttachments, emit, rememberOneShotRef])

  return { uploadPhotoForRow, uploadAudioForRow, completeRow, addAttachments, captionAttachment, removeAttachment, swapAttachmentMedia }
}
