import { useCallback, useEffect, useRef, useState } from 'react'
import { liveValue, useLiveValue, type LiveValue } from './liveValue'
import { latestFrameIndex, pickedFrameIndex, type WeatherRadar } from './weatherLayer'

const STEP_MS = 650
/** Extra ticks the loop rests on the newest frame before starting over. */
const HOLD_TICKS = 3

/**
 * Which radar frame the Karte shows, and the loop over the last hour (components/WeatherLayer ·
 * WeatherRadarControls drives it, the map's radar source reads it). Ported from kp-rueck (R5).
 *
 * Calm by default: it follows the NEWEST frame, paused. The loop runs only when somebody asks
 * for it; stopping lands back on «now». A scrubbed-back frame stays ON THAT FRAME as new ones
 * arrive – the pick is a key, not a position (weatherLayer · pickedFrameIndex) – and falls back
 * to «now» once it has aged out of the hour.
 *
 * In lib, not in the lazy layer module: the source lives inside the map and the controls outside
 * it, so the state has to sit above both.
 *
 * ⚠️ The pick is a store (`picked`), read where the frame is shown (`useRadarFrameIndex` in the
 * map's radar source and the pill), not state of the host (KP phone, 29.11.2026): the loop steps
 * every 650 ms, a scrub per frame, and as state each step rendered all of IncidentWorkspace (or
 * KarteApp). `playing` stays state – it changes on a tap. One playback per host: the Einsatz and
 * «Karte & Objekte» each have their own.
 */
export function useRadarPlayback(radar: WeatherRadar | null | undefined): RadarPlayback {
  const latest = latestFrameIndex(radar)
  const [picked] = useState(() => liveValue<string | null>(null)) // null = follow the newest
  const [playing, setPlaying] = useState(false)
  const hold = useRef(0)

  // The interval reads the frames through a ref and the pick from its store, so a step is one
  // store write – no render of this hook's host, no side effect inside an updater.
  const radarRef = useRef(radar)
  useEffect(() => { radarRef.current = radar }, [radar])

  useEffect(() => {
    if (!playing || latest < 1) return
    const timer = setInterval(() => {
      const current = radarRef.current
      const list = current?.frames ?? []
      const index = pickedFrameIndex(current, picked.get())
      const last = list.length - 1
      if (index < last) {
        picked.set(list[index + 1].key)
      } else if (hold.current < HOLD_TICKS) {
        hold.current += 1
      } else {
        hold.current = 0
        picked.set(list[0]?.key ?? null)
      }
    }, STEP_MS)
    return () => clearInterval(timer)
  }, [playing, latest, picked])

  const frames = radar?.frames
  const pick = useCallback((index: number) => {
    setPlaying(false)
    picked.set(index >= latest ? null : frames?.[index]?.key ?? null)
  }, [latest, frames, picked])

  const togglePlaying = useCallback(() => {
    hold.current = 0
    if (playing) {
      setPlaying(false)
      picked.set(null)
    } else {
      setPlaying(true)
    }
  }, [playing, picked])

  /** back to the calm state: paused on the newest frame (the layer was switched off) */
  const reset = useCallback(() => { setPlaying(false); picked.set(null); hold.current = 0 }, [picked])

  return { picked, playing, pick, togglePlaying, reset }
}

export interface RadarPlayback {
  /** the picked frame's key, `null` = follow the newest – read it with `useRadarFrameIndex` */
  picked: LiveValue<string | null>
  playing: boolean
  /** a scrub: pauses on that frame (the newest one follows «now» again) */
  pick: (index: number) => void
  togglePlaying: () => void
  reset: () => void
}

/** What MapView's radar source reads (components/WeatherLayer · WeatherRadarSource) –
 *  workspace/useKarteWeather · mapRadar. */
export interface MapRadar {
  radar: WeatherRadar
  /** the frame on screen (RadarPlayback · picked) */
  picked: LiveValue<string | null>
  /** 0–100, the Ebenen row's slider */
  opacity: LiveValue<number>
  stale: boolean
}

/** The frame on screen, for a reader in its own leaf (components/WeatherLayer): it renders for a
 *  step of the loop, its host does not. */
export function useRadarFrameIndex(radar: WeatherRadar | null | undefined, picked: LiveValue<string | null>): number {
  return pickedFrameIndex(radar, useLiveValue(picked))
}
