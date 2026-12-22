// Where the station is reached from outside. In the browser that is the page's own address. In the
// iPhone app the page comes out of the app (capacitor://localhost), so its entry (src/native/main)
// says which station it talks to.
let station: string | null = null

/** The web code inside one of the phone apps; a browser build drops everything behind it. */
export const PHONE_APP = import.meta.env.MODE === 'app' || import.meta.env.MODE === 'android'

export function setAppOrigin(origin: string) { station = origin }

/** For an address somebody else opens: a shared link, a QR code, a file's note of its origin. */
export const appOrigin = () => station ?? window.location.origin

/** Whether `url` is on this page's own server. `URL.origin` is «null» for the app's own scheme. */
export const isOwnAddress = (url: URL) => url.protocol === location.protocol && url.host === location.host

/** A map tile for an `<img>`: the app loads it through its proxy, which also keeps it. */
export const tileSrc = (url: string) =>
  import.meta.env.MODE === 'app' ? url.replace(/^https:\/\//, '/__kp/t/') : url
