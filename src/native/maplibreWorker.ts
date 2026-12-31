// The app's lib/maplibreWorker (vite.config · nativeApp puts it in its place).
import { prewarm, setWorkerUrl } from 'maplibre-gl'
import workerUrl from './mapWorker?worker&url'

setWorkerUrl(workerUrl)
// the worker starts while the app signs in, not when the first map already asks for its tiles
prewarm()
