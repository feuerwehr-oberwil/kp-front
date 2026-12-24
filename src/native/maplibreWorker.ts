// The app's lib/maplibreWorker (vite.config · nativeApp puts it in its place).
import { setWorkerUrl } from 'maplibre-gl'
import workerUrl from './mapWorker?worker&url'

setWorkerUrl(workerUrl)
