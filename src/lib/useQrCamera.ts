// The live camera that reads QR codes: the Atemschutz tags (components/TagScan) and the station's
// code on the app's first start (native/StationDoor).
import { useEffect, useRef, useState } from 'react'
import { loadTagDecoder, readTags } from './tagDecoder'

/** the frame handed to the decoder is at most this wide: 12 ms a frame on an iPhone, and a 28 mm
 *  code at arm's length is still ~90 px across (prototype run on the owner's phone, 19.11.2026) */
const FRAME_WIDTH = 1280

/** the torch is a camera constraint Safari and Chrome honour but lib.dom does not list yet */
type TorchSet = MediaTrackConstraintSet & { torch?: boolean }
type TorchCaps = MediaTrackCapabilities & { torch?: boolean }

type Phase = 'starting' | 'live' | 'denied' | 'nocam'

/**
 * Runs the camera into `videoRef` while mounted and hands over every code of every frame – the
 * same one again and again while it lies in view.
 * ⚠️ The stream is stopped on every way out (unmount), or iOS keeps its green dot on.
 */
export function useQrCamera(onCodes: (texts: string[]) => void) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [phase, setPhase] = useState<Phase>('starting')
  const [torch, setTorch] = useState<{ track: MediaStreamTrack; on: boolean } | null>(null)
  const take = useRef(onCodes)
  useEffect(() => { take.current = onCodes })

  useEffect(() => {
    let alive = true
    let stream: MediaStream | undefined
    let raf = 0
    const canvas = document.createElement('canvas')
    const g = canvas.getContext('2d', { willReadFrequently: true })
    const stop = () => {
      alive = false
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) => t.stop())
    }
    // a decoder that cannot load (a precache that missed it, offline) is no scanner: say so, stop
    // the camera, and leave typing as the way in
    loadTagDecoder().catch(() => { if (alive) { setPhase('nocam'); stop() } })

    const frame = async (video: HTMLVideoElement) => {
      if (!alive) return
      if (g && video.readyState >= 2 && video.videoWidth) {
        const scale = Math.min(1, FRAME_WIDTH / video.videoWidth)
        canvas.width = Math.round(video.videoWidth * scale)
        canvas.height = Math.round(video.videoHeight * scale)
        g.drawImage(video, 0, 0, canvas.width, canvas.height)
        const texts = await readTags(g.getImageData(0, 0, canvas.width, canvas.height)).catch(() => [])
        if (alive && texts.length) take.current(texts)
      }
      if (alive) raf = requestAnimationFrame(() => void frame(video))
    }

    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setPhase('nocam'); return }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        })
      } catch (e) {
        if (alive) setPhase(e instanceof DOMException && e.name === 'NotAllowedError' ? 'denied' : 'nocam')
        return
      }
      const video = videoRef.current
      if (!alive || !video) { stream.getTracks().forEach((t) => t.stop()); return }
      video.srcObject = stream
      // a picture that will not play is no scanner either (and the scan may have ended meanwhile)
      try { await video.play() } catch { if (alive) { setPhase('nocam'); stop() } return }
      if (!alive) return
      const track = stream.getVideoTracks()[0]
      const caps: TorchCaps | undefined = track?.getCapabilities?.()
      if (track && caps?.torch) setTorch({ track, on: false })
      setPhase('live')
      void frame(video)
    })()

    return stop
  }, [])

  const toggleTorch = async () => {
    if (!torch) return
    const on = !torch.on
    const set: TorchSet = { torch: on }
    try {
      await torch.track.applyConstraints({ advanced: [set] })
      setTorch({ ...torch, on })
    } catch { /* a camera that lists a torch and refuses it: the button simply stays as it was */ }
  }

  return { videoRef, phase, torch, toggleTorch }
}
