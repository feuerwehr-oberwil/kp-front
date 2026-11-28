// «Üben» on the website: the app's clip player (components/ueben/UebenPlayer) as a page of its own,
// built by `pnpm build:ueben-site` (vite.ueben-site.config.ts) into site/ueben/, which GitHub Pages
// serves as kp-front.ch/ueben/. German only for now; the other languages link here.
// «Selbst ausprobieren» opens the public demo's practice Einsatz (lib/practice · `?ueben=1`).
//
// VITE_UEBEN_APPS="front,rueck" builds the review page instead: one button per app in the head
// switches the player to that app's folder next to front's on kp-ueben (`?app=rueck` opens it).
// `?clip=<id>` opens that clip (the app's help links); without it, where this device left off.

import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../fonts.css'
import '../app.css'
import { appConfig } from '../config/appConfig'
import { IconSprite } from '../lib/icons'
import { cx } from '../lib/cx'
import { UebenPlayer } from '../components/ueben/UebenPlayer'

// the apps the page can show
const APPS = {
  front: { label: 'KP Front', tryIt: 'https://demo.kp-front.ch/?ueben=1' },
  rueck: { label: 'KP Rück', tryIt: 'https://demo.kp-rueck.ch/' },
} as const
type App = keyof typeof APPS
const isApp = (a: string): a is App => a in APPS

const shown: App[] = String(import.meta.env.VITE_UEBEN_APPS ?? 'front').split(',').filter(isApp)
// clipsUrl is front's folder; another app's is its sibling (kp-ueben.pages.dev/<app>)
const folder = (app: App) => new URL(`../${app}`, `${appConfig.ueben.clipsUrl}/`).href

// the landing's theme (site/theme.js: a stored choice, else the OS) in the app's words
let choice: string | null = null
try { choice = localStorage.getItem('kp-landing-theme') } catch { /* storage blocked – follow the OS */ }
const dark = choice ? choice === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
document.documentElement.dataset.theme = dark ? 'night' : 'day'

const titled = (app: App) => { document.title = `${APPS[app].label} – ${appConfig.copy.ueben.player.title}`; return app }
const params = new URLSearchParams(location.search)
const asked = params.get('app') ?? ''
// `?clip=<id>`: the app's help links open the site at their section's clip (lib/ueben/helpClips)
const clip = params.get('clip') ?? undefined
const first = titled(isApp(asked) && shown.includes(asked) ? asked : shown[0] ?? 'front')

function Page() {
  const [app, setApp] = useState<App>(first)
  const pick = (a: App) => {
    setApp(titled(a))
    const url = new URL(location.href)
    url.searchParams.set('app', a)
    history.replaceState(null, '', url)
  }
  const brand = shown.length > 1
    ? shown.map((a) => (
        <button key={a} type="button" className={cx('ip-btn', a === app && 'primary')} aria-pressed={a === app} onClick={() => pick(a)}>
          {APPS[a].label}
        </button>
      ))
    : <a className="ip-btn quiet" href="../">{appConfig.copy.ueben.player.brand}</a>
  return (
    <UebenPlayer key={app} base={folder(app)} start={app === first ? clip : undefined} tryIt={{ href: APPS[app].tryIt }} brand={brand} />
  )
}

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <IconSprite />
      <Page />
    </StrictMode>,
  )
}
