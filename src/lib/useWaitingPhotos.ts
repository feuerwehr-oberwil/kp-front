// The poster's photos: on their way to the server, and read back (useSavedPhoto). Each one is stored on the phone before its upload
// (lib/mediaQueue – the editor's own queue) and leaves it once its Beilage is saved: a photo taken
// here may exist nowhere else.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { captureApi, isBeyondPoster, isNetworkFailure } from './captureClient'
import { fillTemplate } from './format'
import type { JournalOwner } from './journalStore'
import { ApiError } from './api'
import { newId } from './ids'
import { prepareUploadImage } from './imagePrep'
import { clearIncidentMedia, enqueueMedia, flushMediaQueue, isReceipt, listMediaQueue, retireMediaReceipts, type MediaQueueItem } from './mediaQueue'
import { serverNowIso } from './serverClock'

/** The poster has no account: its photos are apart from what an editor captured on the same phone. */
const OWNER: JournalOwner = { key: 'poster', adoptsLegacy: false }

/** A photo whose Beilage is not saved yet, with a picture of it: none when this phone does not hold
 *  its bytes any more, and the server gives a poster without a login none. */
export interface WaitingPhoto { id: string; preview?: string }

export function useWaitingPhotos({ token, incidentId, link, onGone }: {
  token: string
  incidentId: string
  /** records the uploaded photo as a Beilage; rejects when it is not saved, and is asked again with the next send */
  link: (photo: { id: string; url: string }) => Promise<unknown>
  /** the poster no longer reaches the Einsatz: the names of the photos that did not arrive */
  onGone: (error: unknown, files: string[]) => void
}) {
  const [waiting, setWaiting] = useState<WaitingPhoto[]>([])
  const [failed, setFailed] = useState<'offline' | 'error' | null>(null)
  const [sending, setSending] = useState(false)
  /** the phone refused to store one: it is lost when the page closes */
  const [unkept, setUnkept] = useState(false)
  // not useLatest: shared with the poster, that one line becomes a file of its own in every first start
  const calls = useRef({ link, onGone })
  useLayoutEffect(() => { calls.current = { link, onGone } })
  const previews = useRef(new Map<string, string>())

  const show = useCallback((items: MediaQueueItem[]) => {
    const urls = previews.current
    for (const [id, url] of urls) if (!items.some((i) => i.id === id)) { URL.revokeObjectURL(url); urls.delete(id) }
    setWaiting(items.map((i) => {
      if ('blob' in i && i.blob instanceof Blob && !urls.has(i.id)) urls.set(i.id, URL.createObjectURL(i.blob))
      return { id: i.id, preview: urls.get(i.id) }
    }))
  }, [])
  useEffect(() => { const urls = previews.current; return () => { urls.forEach((url) => URL.revokeObjectURL(url)); urls.clear() } }, [])

  /** Upload what waits, then record each photo that arrived. */
  const send = useCallback(async () => {
    setSending(true)
    try {
      let refused: unknown
      const { remaining } = await flushMediaQueue(incidentId, async (id, blob, _kind, filename, uploadId) => {
        try {
          return await captureApi.uploadPhoto(token, id, blob, filename, uploadId)
        } catch (e) {
          refused = e
          throw isNetworkFailure(e) ? new ApiError(0, 'offline') : e
        }
      }, { retry: true, owner: OWNER })
      let left = remaining
      for (const receipt of remaining.filter(isReceipt)) {
        try {
          await calls.current.link({ id: receipt.url.slice(receipt.url.lastIndexOf('/') + 1), url: receipt.url })
          await retireMediaReceipts(incidentId, [receipt])
          left = left.filter((i) => i !== receipt)
          show(left)
        } catch (e) { refused = e }
      }
      show(left)
      if (left.length && isBeyondPoster(refused)) {
        calls.current.onGone(refused, left.map((i) => i.filename))
        await clearIncidentMedia(incidentId, OWNER)
        return
      }
      setFailed(!left.length ? null : !navigator.onLine || isNetworkFailure(refused) ? 'offline' : 'error')
    } finally { setSending(false) }
  }, [incidentId, show, token])

  // what an earlier visit of this page left on the phone
  useEffect(() => {
    void listMediaQueue(incidentId, OWNER).then((items) => { if (items.length) { show(items); void send() } })
  }, [incidentId, send, show])

  /** Store every picked photo, then send them one after the other. False for one that could not be read. */
  const add = async (files: File[]) => {
    setSending(true)
    let read = true
    for (const file of files) {
      try {
        const blob = await prepareUploadImage(file)
        const kept = await enqueueMedia(incidentId, newId('ph'), 'photo', blob, file.name || 'beilage.jpg', serverNowIso(), undefined, 'attachment', undefined, undefined, OWNER.key)
        if (!kept) setUnkept(true)
      } catch { read = false }
    }
    show(await listMediaQueue(incidentId, OWNER))
    await send()
    return read
  }

  return { waiting, unkept, failed, sending, send, add }
}

/** A photo that is saved already, as an object URL for as long as it is shown. Undefined while it loads
 *  and when it cannot be had; the next visit of the page asks again. */
export function useSavedPhoto(token: string, incidentId: string, url: string) {
  const [src, setSrc] = useState<string>()
  const mediaId = url.slice(url.lastIndexOf('/') + 1)
  useEffect(() => {
    const ctl = new AbortController()
    let made: string | undefined
    captureApi.photo(token, incidentId, mediaId, ctl.signal).then((blob) => {
      if (!ctl.signal.aborted) setSrc(made = URL.createObjectURL(blob))
    }).catch(() => { /* stays undefined */ })
    return () => { ctl.abort(); if (made) URL.revokeObjectURL(made) }
  }, [token, incidentId, mediaId])
  return src
}

/** «Foto schaden.jpg», for the list of what did not arrive. */
export const lostPhotoLine = (file: string) => fillTemplate(appConfig.copy.capture.lostPhoto, { file })
