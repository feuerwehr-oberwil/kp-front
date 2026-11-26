// «Üben» on the website: the app's clip player (components/ueben/UebenPlayer) as a page of its own,
// built by `pnpm build:ueben-site` (vite.ueben-site.config.ts) into site/ueben/, which GitHub Pages
// serves as kp-front.ch/ueben/. German only for now; the other languages link here.
// «Selbst ausprobieren» opens the public demo's practice Einsatz (lib/practice · `?ueben=1`).

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../fonts.css'
import '../app.css'
import { appConfig } from '../config/appConfig'
import { IconSprite } from '../lib/icons'
import { UebenPlayer } from '../components/ueben/UebenPlayer'

// the landing's theme (site/theme.js: a stored choice, else the OS) in the app's words
let choice: string | null = null
try { choice = localStorage.getItem('kp-landing-theme') } catch { /* storage blocked – follow the OS */ }
const dark = choice ? choice === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
document.documentElement.dataset.theme = dark ? 'night' : 'day'

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <IconSprite />
      <UebenPlayer base={appConfig.ueben.clipsUrl} tryIt={{ href: 'https://demo.kp-front.ch/?ueben=1' }}
        brand={<a className="ip-btn quiet" href="../">{appConfig.copy.ueben.player.brand}</a>} />
    </StrictMode>,
  )
}
