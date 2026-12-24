import { appConfig } from '../config/appConfig'
import { micFailedText } from './permissionPath'
import { microphoneInUse } from './soundOnSilent'
import { toast } from './ui'

/** A finished recording, as a session `blob:` URL. */
export interface MicClip { url: string; secs: number; startedAt: string }

/** A running recording (`recordMic`). */
export interface MicTake {
  startedAt: number
  /** resolves once it is over and the microphone is given back – stopped here, or ended by the
   *  device (a call takes the microphone). Null: it was dropped, or no sound came in (a toast says so). */
  ended: Promise<MicClip | null>
  stop: () => void
  /** stop, and throw away what was recorded */
  drop: () => void
}

/**
 * Ask for the microphone and record: the one recorder behind the composer (useMicTake) and the
 * held «Eintrag» (useVoiceMemo). The microphone is given back on every way out.
 *
 * ⚠️ `wanted` is asked again when the permission prompt is answered, because the prompt can outlive
 * the surface that asked. A stream nobody waits for any more is released at once: iOS otherwise
 * keeps the orange dot on, with nothing in the app left to turn it off.
 *
 * Null = no recording: refused or failed (a toast says which), or no longer wanted.
 */
export async function recordMic(wanted: () => boolean): Promise<MicTake | null> {
  const givenBack = microphoneInUse()
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (e) {
    givenBack()
    if (wanted()) toast(micFailedText(e), { icon: 'mic', tone: 'fail' })
    return null
  }
  const release = () => {
    stream.getTracks().forEach((t) => t.stop())
    givenBack()
  }
  if (!wanted()) { release(); return null }
  try {
    const rec = new MediaRecorder(stream)
    const chunks: Blob[] = []
    const startedAt = Date.now()
    let dropped = false
    const ended = new Promise<MicClip | null>((resolve) => {
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      rec.onstop = () => {
        release()
        const silent = !dropped && !chunks.length
        if (silent) toast(appConfig.copy.toast.micFailed, { icon: 'mic', tone: 'fail' })
        resolve(dropped || silent ? null : {
          url: URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || 'audio/webm' })),
          secs: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
          startedAt: new Date(startedAt).toISOString(),
        })
      }
    })
    rec.start()
    const stop = () => { try { rec.stop() } catch { /* already stopped */ } }
    return { startedAt, ended, stop, drop: () => { dropped = true; stop() } }
  } catch {
    release()
    // not «verweigert» – the microphone WAS granted; the recorder could not be started
    toast(appConfig.copy.toast.micFailed, { icon: 'mic', tone: 'fail' })
    return null
  }
}
