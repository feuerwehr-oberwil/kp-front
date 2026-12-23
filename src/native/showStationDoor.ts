import { createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { liftBootCover } from '../lib/snailLaunch'
import { StationDoor } from './StationDoor'

/** Puts the first screen on the page, in place of the app (native/main.tsx). */
export function showStationDoor() {
  const root = document.getElementById('root')
  if (!root) return
  void liftBootCover(root)
  createRoot(root).render(createElement(StrictMode, null, createElement(StationDoor)))
}
