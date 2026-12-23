// Where the web code inside the app starts (scripts/native-build.ts puts it in place of
// src/main.tsx): first the parts the browser would bring, then the station, then the app itself.
import './browserParts'
import '../fonts.css'
import { setAppOrigin } from '../lib/appOrigin'
import { currentStation, dropPageData } from './station'

async function start() {
  const url = await currentStation()
  if (url) {
    setAppOrigin(url)
    await import('../main')
  } else {
    await dropPageData()
    ;(await import('./showStationDoor')).showStationDoor()
  }
}
void start()
