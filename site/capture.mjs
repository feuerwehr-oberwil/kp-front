#!/usr/bin/env node
/**
 * Capture the screenshots for the landing page and the README.
 *
 *   node site/capture.mjs                       # against the public demo
 *   node site/capture.mjs --base http://localhost:5188
 *   node site/capture.mjs --only feuer,trupps   # only individual shots (either pass)
 *
 * Drives a real instance with Playwright and hides the demo chrome (welcome dialog, DEMO
 * ribbon, alarm strips). Two passes:
 *
 *   devices  – what the landing page shows: the app on an iPad and on an iPhone, full UI, in
 *              both themes → shots/<device>/<name>.webp and shots/dark/<device>/<name>.webp.
 *              The day «karte» pair is also the app's install window (public/screenshots/).
 *   desktop  – day theme only: the link-preview JPEG (shots/lage.jpg) and the README PNGs
 *              (docs/screenshots/)
 *   loops    – only with --loops: a few seconds of the app at work, recorded on the device
 *              shots' frame and named after the still they replace → loops/<device>/<name>.mp4
 *              and loops/dark/<device>/<name>.mp4. Needs ffmpeg (on PATH, or FFMPEG=/path; with
 *              uv: FFMPEG=$(uv run -q --with imageio-ffmpeg python -c 'import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())')).
 *              The page lists which stills have a loop (LOOPS in index.template.html).
 *
 * --theme light|dark limits the device pass to one theme; --site-only skips the README PNGs;
 * --docs-only writes only the README PNGs. --variants captures nothing: it rebuilds the smaller
 * copies (see `widths` below) from the device pictures already in shots/. The device image names are the contract with
 * `hero.img` and `chapters[].img` in site/content/de.json – rename one here, rename it there.
 */
import { chromium } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const SHOTS = join(HERE, 'shots')
// The README images come out of the same page states as the link preview – a shot with `docs:`
// writes both in one pass, so they cannot drift apart.
const DOCS_SHOTS = join(HERE, '..', 'docs', 'screenshots')
// The two pictures of the browser's install window (vite.config.ts · manifest.screenshots) are
// copies of the day «karte» shots, by device.
const INSTALL_SHOTS = join(HERE, '..', 'public', 'screenshots')
const INSTALL_NAME = { tablet: 'wide.webp', phone: 'narrow.webp' }

const DEFAULT_BASE = 'https://demo.kp-front.ch'
// The encoding happens inside the Chromium Playwright ships anyway – no second dependency.
const WEBP_QUALITY = 0.8
// The one JPEG: link previews (og:image). WhatsApp, Facebook and friends show no WebP.
const OG_QUALITY = 0.82

const argv = process.argv.slice(2)
const arg = (name) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}
const base = (arg('base') || DEFAULT_BASE).replace(/\/$/, '')
const only = arg('only')?.split(',').map((s) => s.trim()).filter(Boolean)
// The README PNGs are viewed enlarged on GitHub and want 2x: the normal run first, then
// `--scale 2 --docs-only`.
const docsOnly = argv.includes('--docs-only')
const siteOnly = argv.includes('--site-only')
const loopsOnly = argv.includes('--loops')
const requestedTheme = arg('theme')
if (requestedTheme && !['light', 'dark'].includes(requestedTheme)) throw new Error('--theme must be light or dark')
const themes = requestedTheme ? [requestedTheme] : ['light', 'dark']
if (docsOnly && (siteOnly || requestedTheme === 'dark')) throw new Error('--docs-only requires light theme and cannot be combined with --site-only')
// Desktop capture resolution: 1 for the link preview, 2 for the README images (see above).
const scale = Number(arg('scale') || 1)
// The public demo lets you in without signing in. A local instance does not – there it takes a
// role and a PIN, otherwise the browser sits at the login screen and runs into the timeout.
const pin = arg('pin')
const variantsOnly = argv.includes('--variants')
const wanted = (name) => !only || only.includes(name)

/** Demo chrome that has no business being in a marketing picture. */
const HIDE_CSS = `
  .demo-ribbon, .demo-welcome-scrim, .kp-toast, [data-sonner-toaster] { display: none !important; }
  /* The floating new-alarm strip (.dv-banner): on the public demo a fresh Alarm keeps coming
     in. Real product behaviour, but transient chrome – in a still it reads like an error. */
  .dv-banner { display: none !important; }
  /* The Meldeleiste (.ml) for the same reason (06.10.2026): the demo's seeded AS-Trupps run
     overdue within minutes of a reset, so «Atemschutz überfällig» lay across the head of every
     picture. The Trupps board still shows the overdue Trupps; only the floating row goes. */
  .ml { display: none !important; }
`

// ─── Device pass ──────────────────────────────────────────────────────────────
//
// Each device is shot at its real screen size, with its safe-area insets emulated: the app runs
// with `viewport-fit=cover`, so on a device the map sits under the status bar and the bars keep
// clear of the home indicator – and so it does here. The picture then keeps only part of that
// gap (`keep`, in points): on the page there is no status bar, and the full gap would read as
// dead padding. The crop happens in the file, never in CSS – negative margins inside a rounded,
// clipped frame left an empty band under the picture in Safari (19.11.2026).
//
// ⚠️ Playwright's `devices['iPhone 14']` is the SAFARI viewport (390×664), not the screen. An
// installed app has the whole 390×844 – the preset's pictures came out a third too short.
//
// `widths` are the smaller copies of each picture, at shots/[dark/]<device>/<w>/<name>.webp, that
// the page's `srcset` offers next to the full `width`. They follow the pictures' CSS widths times
// 1–3x pixel density (index.template.html, the `sizes` beside each `srcset`): the iPad picture
// shows at 230–883 px, the iPhone picture at 130–310 px. Each width gives a whole-pixel height
// (1600 × 1090 and 780 × 1592 scaled, ±0.02 px): a rounded height would change the picture's
// ratio, and the page lays a loaded picture out by its own ratio – everything below would move
// by a fraction of a pixel. The template lists the same numbers – change both, then `--variants`.
// src/lib/landingImages.test.ts fails on a listed file that is missing.
const DEVICES = {
  tablet: { viewport: { width: 1180, height: 820 }, scale: 2, insets: { top: 24, bottom: 20 }, keep: { top: 8, bottom: 20 }, width: 1600, widths: [502, 640, 800, 960, 1280], mobile: false },
  phone: { viewport: { width: 390, height: 844 }, scale: 3, insets: { top: 47, bottom: 34 }, keep: { top: 19, bottom: 14 }, width: 780, widths: [244, 268, 317, 390, 463, 634], mobile: true },
}

// The Feuer symbol, selected with its detail panel open. The seeded Trupp pill «Müller H.» lies
// right on top of the fire, so a real tap at that spot selects the Trupp: the tap goes straight
// to the Feuer marker instead (a touch-type pointerdown/up – the marker selects on its hold
// gesture's tap, see useHoldToDrag). The Feuer glyph is the one marker that draws `.sym-spread`.
const selectFeuer = async (page) => {
  await page.evaluate(() => {
    const marker = [...document.querySelectorAll('.marker')].find((el) => el.querySelector('.sym-spread'))
    if (!marker) throw new Error('Feuer marker not found')
    const r = marker.getBoundingClientRect()
    const o = { bubbles: true, cancelable: true, composed: true, pointerId: 7, isPrimary: true, button: 0, buttons: 1, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pointerType: 'touch' }
    marker.dispatchEvent(new PointerEvent('pointerdown', o))
    marker.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 }))
  })
  await page.waitForTimeout(1500)
}

// The Einsatz camera fits the whole incident, so at load the Schloss is small in the frame.
// Three wheel notches around the fire (≈2.3×) make the scene readable and keep the street and
// the hose line in view; the same on both devices, so the hero pair shows one picture twice.
const zoomToScene = async (page, notches = 3) => {
  const c = await page.evaluate(() => {
    const marker = [...document.querySelectorAll('.marker')].find((el) => el.querySelector('.sym-spread'))
    const r = marker.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  for (let i = 0; i < notches; i++) {
    await page.mouse.move(c.x, c.y)
    await page.mouse.wheel(0, -240)
    await page.waitForTimeout(500)
  }
  await page.waitForTimeout(2500) // tiles for the new zoom
}

// The same for a plan: at sheet scale (Modul 1 is 1:2500) the Karte's symbols, mirrored onto
// it through the demo's georeference, pile up on the castle. Zoom on the castle – a fixed spot
// of the sheet (`at`, fractions of it) – until they stand apart.
// Where the castle sits on the Schloss's Modul 1 sheet, as fractions of the page.
const CASTLE = { x: 0.53, y: 0.475 }
const zoomOnSheet = (at, notches) => async (page) => {
  // the sheet is drawn as image tiles (Whiteboard · wb-tile); their union is the whole page
  const r = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('img[class*="wb-tile"]')].map((el) => el.getBoundingClientRect()).filter((b) => b.width > 0)
    if (!tiles.length) return null
    const x = Math.min(...tiles.map((b) => b.left)), y = Math.min(...tiles.map((b) => b.top))
    return { x, y, w: Math.max(...tiles.map((b) => b.right)) - x, h: Math.max(...tiles.map((b) => b.bottom)) - y }
  })
  if (!r) throw new Error('plan sheet not found')
  for (let i = 0; i < notches; i++) {
    await page.mouse.move(r.x + at.x * r.w, r.y + at.y * r.h)
    await page.mouse.wheel(0, -240)
    await page.waitForTimeout(400)
  }
  await page.waitForTimeout(2000)
}

// The app remembers the last view across loads, so every shot navigates first – the map shots
// too. The iPad's rail buttons carry plain names (exact match: «Gebäude» must not hit the
// «Gebäude-Info» pill); the phone's bottom bar names carry a status («Pläne · Modul 1»,
// «Rapport · 4 offen»), so there they match by prefix.
const navTo = (name) => async (page) => {
  const rail = page.locator('.nav-item').getByText(name, { exact: true })
  if (await rail.count()) await rail.first().click()
  else await page.getByRole('button', { name: new RegExp(`^${name}`) }).last().click()
  await page.waitForTimeout(2500)
}
const then = (...steps) => async (page) => { for (const step of steps) await step(page) }
const openPlan = async (page) => {
  await page.getByRole('button', { name: /^Pläne/ }).first().click()
  await page.waitForTimeout(800)
  await page.getByText('Modul 1', { exact: true }).last().click()
  await page.waitForTimeout(3500)
}
const openVerlauf = async (page) => {
  await navTo('Karte')(page)
  await page.getByRole('button', { name: /^Verlauf/ }).first().click()
  await page.waitForTimeout(2500)
}

/** One device shot = a fresh load of the demo, then `prep`. Atemschutz first: the seeded
 *  Trupps go overdue ~10 min after a reset. */
const deviceShots = [
  { device: 'phone', name: 'trupps', prep: navTo('Trupps') },
  { device: 'tablet', name: 'karte', prep: then(navTo('Karte'), zoomToScene) },
  { device: 'phone', name: 'karte', prep: then(navTo('Karte'), zoomToScene) },
  { device: 'tablet', name: 'feuer', prep: then(navTo('Karte'), zoomToScene, selectFeuer) },
  { device: 'phone', name: 'feuer', prep: then(navTo('Karte'), zoomToScene, selectFeuer) },
  { device: 'tablet', name: 'plan', prep: then(navTo('Modul 1'), zoomOnSheet(CASTLE, 12)) },
  { device: 'phone', name: 'plan', prep: then(openPlan, zoomOnSheet(CASTLE, 12)) },
  { device: 'phone', name: 'verlauf', prep: openVerlauf },
  { device: 'tablet', name: 'rapport', prep: navTo('Rapport') },
  { device: 'phone', name: 'rapport', prep: navTo('Rapport') },
]

/**
 * Crops one capture to `keep` (device pixels from `cut`), scales it to `width` and encodes it.
 * `page` is a blank tab of the same browser – the app has nothing to do with it. The source is
 * the lossless PNG, except for `--variants`, which scales the stored WebP (`from`).
 */
const encode = async (page, png, { width, type, quality, cut, crop, from = 'image/png' }) => {
  const b64 = await page.evaluate(async ([src, width, type, quality, cut, crop]) => {
    const img = new Image()
    img.src = src
    await img.decode()
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight
    if (cut) { sy = cut.top; sh -= cut.top + cut.bottom }
    if (crop) {
      // A window around (cx, cy) at 1/zoom size – the link preview's close-up of the Einsatzort.
      sw = img.naturalWidth / crop.zoom
      sh = img.naturalHeight / crop.zoom
      sx = Math.min(Math.max(crop.cx * img.naturalWidth - sw / 2, 0), img.naturalWidth - sw)
      sy = Math.min(Math.max(crop.cy * img.naturalHeight - sh / 2, 0), img.naturalHeight - sh)
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = Math.round(sh * (width / sw))
    const ctx = canvas.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL(type, quality).split(',')[1]
  }, [`data:${from};base64,${png.toString('base64')}`, width, type, quality, cut ?? null, crop ?? null])
  return Buffer.from(b64, 'base64')
}

const prefsCookie = (theme, mode) => {
  const { host, protocol } = new URL(base)
  return {
    name: 'kp-front-prefs',
    value: encodeURIComponent(JSON.stringify({ theme: theme === 'dark' ? 'night' : 'day', mode })),
    domain: host.split(':')[0],
    path: '/',
    secure: protocol === 'https:',
    sameSite: 'Lax',
    expires: Math.floor(Date.now() / 1000) + 3600,
  }
}

/** Loads the demo into `page` until the app stands, signed in if `--pin`, demo chrome hidden. */
const openApp = async (page) => {
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  const app = page.getByRole('button', { name: 'Karte', exact: true }).first()
  const role = page.getByRole('button', { name: /Führungsunterstützung/ }).first()
  // Every device shot opens a fresh page in the same context, so only the first one meets the
  // login screen – the rest arrive signed in by the session cookie.
  if (pin) await role.or(app).first().waitFor({ timeout: 45000 })
  if (pin && await role.isVisible()) {
    await role.click()
    for (const digit of pin) {
      await page.keyboard.press(digit)
      await page.waitForTimeout(80)
    }
    await page.waitForTimeout(2500)
    // First-visit dialogs that don't exist on the demo thanks to kp.demo.welcomed.
    for (const label of [/Los geht/i, /Verstanden/i]) {
      const btn = page.getByRole('button', { name: label })
      if (await btn.count()) await btn.first().click().catch(() => {})
    }
  }
  await app.waitFor({ timeout: 45000 })
  await page.addStyleTag({ content: HIDE_CSS })
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(1500)
  // The Gebäude card opens by itself the first time a device shows this Einsatz. Right for an
  // operator, wrong in a picture of the map: close it.
  const buildingX = page.locator('section[aria-label="Gebäude"] button[aria-label="Schliessen"]')
  if (await buildingX.count()) {
    await buildingX.first().click().catch(() => {})
    await page.waitForTimeout(400)
  }
}

const captureDevices = async (browser, theme) => {
  const shots = deviceShots.filter((s) => wanted(s.name))
  for (const [device, d] of Object.entries(DEVICES)) {
    const mine = shots.filter((s) => s.device === device)
    if (!mine.length) continue
    const output = join(SHOTS, ...(theme === 'dark' ? ['dark'] : []), device)
    mkdirSync(output, { recursive: true })
    const ctx = await browser.newContext({
      viewport: d.viewport,
      deviceScaleFactor: d.scale,
      isMobile: d.mobile,
      hasTouch: true,
      locale: 'de-CH',
      timezoneId: 'Europe/Zurich',
      colorScheme: theme,
      reducedMotion: 'reduce',
    })
    await ctx.addCookies([prefsCookie(theme, 'map')])
    await ctx.addInitScript(() => {
      try { localStorage.setItem('kp.demo.welcomed', '1') } catch { /* private mode */ }
    })
    const encoder = await ctx.newPage()
    console.log(`→ ${base} (${device}, ${theme})`)
    for (const shot of mine) {
      const page = await ctx.newPage()
      page.on('pageerror', (e) => console.warn('  ! page error:', String(e).slice(0, 120)))
      const cdp = await ctx.newCDPSession(page)
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { ...d.insets, left: 0, right: 0 } })
      await openApp(page)
      if (shot.prep) await shot.prep(page)
      const png = await page.screenshot({ type: 'png' })
      const cut = { top: (d.insets.top - d.keep.top) * d.scale, bottom: (d.insets.bottom - d.keep.bottom) * d.scale }
      for (const width of [d.width, ...d.widths]) {
        const dir = width === d.width ? output : join(output, String(width))
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, `${shot.name}.webp`), await encode(encoder, png, { width, type: 'image/webp', quality: WEBP_QUALITY, cut }))
      }
      if (theme === 'light' && shot.name === 'karte') copyFileSync(join(output, 'karte.webp'), join(INSTALL_SHOTS, INSTALL_NAME[device]))
      console.log(`  ✓ ${device}/${shot.name}.webp (+ ${d.widths.join(', ')})`)
      await page.close()
    }
    await ctx.close()
  }
}

// ─── Desktop pass: link preview + README ──────────────────────────────────────
//
// One shot = one view from the left nav rail. `og` marks the link-preview picture (a crop
// around the Einsatzort: the Einsatz camera fits the whole incident, so the Schloss is small in
// the full frame); `docs` names the README PNG written from the same page state.
const VIEWPORT = { width: 1500, height: 937 }
const desktopShots = [
  { name: 'lage', nav: 'Karte', settle: 3500, docs: 'lage', og: true, crop: { cx: 0.49, cy: 0.6, zoom: 1.8 } },
  { name: 'gebaeude', nav: 'Gebäude', settle: 1500, docs: 'gebaeude' },
  { name: 'atemschutz', nav: 'Trupps', settle: 1200, docs: 'atemschutz' },
  { name: 'mittel', nav: 'Material', settle: 1200, docs: 'mittel' },
]

const captureDesktop = async (browser) => {
  const shots = desktopShots.filter((s) => wanted(s.name) && ((s.og && !docsOnly) || (s.docs && !siteOnly)))
  if (!shots.length) return
  mkdirSync(DOCS_SHOTS, { recursive: true })
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    // Never below 2: the link preview is a crop and a 1× capture would be upscaled.
    deviceScaleFactor: Math.max(2, scale),
    locale: 'de-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  })
  await ctx.addCookies([prefsCookie('light', 'map')])
  await ctx.addInitScript(() => {
    try { localStorage.setItem('kp.demo.welcomed', '1') } catch { /* private mode */ }
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.warn('  ! page error:', String(e).slice(0, 120)))
  const encoder = await ctx.newPage()
  console.log(`→ ${base} (desktop)`)
  await openApp(page)
  for (const shot of shots) {
    await page.getByRole('button', { name: shot.nav, exact: true }).and(page.locator('.nav-item')).first().click()
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(shot.settle)
    const png = await page.screenshot({ type: 'png' })
    if (shot.og && !docsOnly) {
      writeFileSync(join(SHOTS, `${shot.name}.jpg`), await encode(encoder, png, { width: VIEWPORT.width, type: 'image/jpeg', quality: OG_QUALITY, crop: shot.crop }))
      console.log(`  ✓ ${shot.name}.jpg  (link preview)`)
    }
    // PNG, because README images are often viewed enlarged on GitHub and text should stay
    // lossless there. A cropped shot goes through the same canvas, at the capture's own scale.
    if (shot.docs && !siteOnly) {
      const out = shot.crop
        ? await encode(encoder, png, { width: Math.round(VIEWPORT.width * scale), type: 'image/png', crop: shot.crop })
        : png
      writeFileSync(join(DOCS_SHOTS, `${shot.docs}.png`), out)
      console.log(`  ✓ docs/screenshots/${shot.docs}.png`)
    }
  }
  await ctx.close()
}

// `--variants`: the smaller copies again, from the full pictures already in shots/ – after the
// `widths` changed, without capturing anything. Scaling a stored WebP re-encodes it once more;
// a capture writes its copies from the lossless PNG instead.
const writeVariants = async (browser) => {
  const ctx = await browser.newContext()
  const encoder = await ctx.newPage()
  for (const theme of themes) {
    for (const [device, d] of Object.entries(DEVICES)) {
      const dir = join(SHOTS, ...(theme === 'dark' ? ['dark'] : []), device)
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.webp') && wanted(f.replace(/\.webp$/, '')))) {
        const full = readFileSync(join(dir, file))
        for (const width of d.widths) {
          mkdirSync(join(dir, String(width)), { recursive: true })
          writeFileSync(join(dir, String(width), file), await encode(encoder, full, { width, type: 'image/webp', quality: WEBP_QUALITY, from: 'image/webp' }))
        }
        console.log(`  ✓ ${theme === 'dark' ? 'dark/' : ''}${device}/${file} → ${d.widths.join(', ')}`)
      }
    }
  }
  await ctx.close()
}

// ─── Loop pass (--loops) ──────────────────────────────────────────────────────
//
// A loop is the device shot of the same name, in motion: `prep` sets the scene off camera,
// `act` is what gets recorded – a few seconds, starting and ending at rest – and `undo` taps
// Rückgängig that often afterwards, so the next take (the other theme) starts from the same map. Frames come from
// Chromium's screencast (only on repaint, each with its timestamp) and ffmpeg turns them into a
// constant 30 fps H.264 MP4 – the one format every phone plays muted inline. The screencast
// ignores deviceScaleFactor (frames come in CSS pixels), so the crop is in points and the loop is
// scaled up to the still's width: same frame as the still, a little softer.
//
// ⚠️ The acts change the demo and land in its Verlauf, and Rückgängig does not catch every one:
// record each theme right after its own «Demo reset» (`--theme light`, reset, `--theme dark`),
// and reset once more at the end. Scenes run in list order, so the Verlauf take comes first and
// shows none of the others; the Trupps take comes last and waits for an overdue clock.
const LOOPS_DIR = join(HERE, 'loops')
const FFMPEG = process.env.FFMPEG || 'ffmpeg'
const LOOP_CRF = '30'

/** A finger drawn through `pts` (screen px): down, a short glide per leg, up. */
const stroke = async (page, pts) => {
  await page.mouse.move(pts[0].x, pts[0].y)
  await page.mouse.down()
  for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y, { steps: 10 })
  await page.mouse.up()
}
const fireAt = (page) => page.evaluate(() => {
  const r = [...document.querySelectorAll('.marker')].find((el) => el.querySelector('.sym-spread')).getBoundingClientRect()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
})
const tool = (page, name) => page.getByRole('button', { name, exact: true }).first().click()

const loopScenes = [
  {
    // Verlauf: an Eintrag typed on the map, then found at the top of the Verlauf.
    device: 'phone', name: 'verlauf',
    prep: navTo('Karte'),
    act: async (page) => {
      await page.waitForTimeout(600)
      await page.getByRole('button', { name: /^Eintrag/ }).last().click()
      await page.waitForTimeout(800)
      await page.keyboard.type('Wasserversorgung ab H1 steht', { delay: 55 })
      await page.waitForTimeout(400)
      await page.getByRole('button', { name: /Erfassen/ }).last().click()
      await page.waitForTimeout(900)
      await page.getByRole('button', { name: /^Verlauf/ }).first().click()
      await page.waitForTimeout(2600)
    },
  },
  {
    // Hero: a second attack line drawn by finger from the TLF round the castle to the Feuer.
    device: 'tablet', name: 'karte',
    prep: async (page) => { await navTo('Karte')(page); await zoomToScene(page, 2) },
    act: async (page) => {
      const f = await fireAt(page)
      await page.waitForTimeout(700)
      await tool(page, 'Linie')
      await page.waitForTimeout(700)
      await stroke(page, [{ x: f.x + 20, y: f.y - 262 }, { x: f.x - 60, y: f.y - 200 }, { x: f.x - 120, y: f.y - 110 }, { x: f.x - 110, y: f.y - 20 }, { x: f.x - 45, y: f.y + 2 }])
      await page.waitForTimeout(1100)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(1600)
    },
    undo: 1,
  },
  {
    // Lagebild: a Drehleiter picked from the symbols and set on the Schlossgasse.
    device: 'tablet', name: 'feuer',
    prep: async (page) => { await navTo('Karte')(page); await zoomToScene(page, 2) },
    act: async (page) => {
      const f = await fireAt(page)
      await page.waitForTimeout(700)
      await tool(page, 'Symbol')
      await page.waitForTimeout(700)
      await page.locator('.sym-search input').locator('visible=true').first().pressSequentially('Drehl', { delay: 90 })
      await page.waitForTimeout(500)
      await page.locator('.sym-cell').filter({ hasText: 'Drehleiter' }).locator('visible=true').first().click()
      await page.waitForTimeout(500)
      await page.mouse.click(f.x + 305, f.y - 275)
      await page.waitForTimeout(1300)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(1500)
    },
    undo: 1,
  },
  {
    // Objektplan: the Angriffsweg sketched by finger on Modul 1, from the street into the castle.
    device: 'tablet', name: 'plan',
    prep: then(navTo('Modul 1'), zoomOnSheet(CASTLE, 12)),
    act: async (page) => {
      // zoomOnSheet leaves the castle at the same spot of the screen every time; on the sheet the
      // Feuer is a picture, not a map marker, so the path is in fractions of the viewport
      const v = page.viewportSize()
      const at = (x, y) => ({ x: v.width * x, y: v.height * y })
      await page.waitForTimeout(700)
      await tool(page, 'Linie')
      await page.waitForTimeout(700)
      await stroke(page, [at(0.36, 0.2), at(0.43, 0.34), at(0.53, 0.47), at(0.62, 0.55)])
      await page.waitForTimeout(1100)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(1600)
    },
    undo: 1,
  },
  {
    // Trupps: an overdue clock, red – Kontakt, and it starts again at 0:00. The list puts the
    // most overdue Trupp first. On an untouched demo every new tab pins the seeded clocks to its
    // own arrival (demoSeedRebase), so the take waits in its own page for the ⚠ badge.
    device: 'phone', name: 'trupps',
    prep: async (page) => {
      await navTo('Trupps')(page)
      console.log('  … trupps: waiting for an overdue clock (up to 15 min)')
      await page.locator('button[aria-live="assertive"]').first().waitFor({ timeout: 15 * 60_000 })
    },
    act: async (page) => {
      await page.waitForTimeout(2000)
      await page.getByRole('button', { name: /Kontakt/ }).first().click()
      await page.waitForTimeout(3000)
    },
  },
]

/** Records `act` from the screencast; returns the JPEG frames with their timestamps (s). */
const record = async (page, cdp, act) => {
  const frames = []
  cdp.on('Page.screencastFrame', (f) => {
    frames.push({ jpeg: Buffer.from(f.data, 'base64'), t: f.metadata.timestamp })
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
  })
  const v = page.viewportSize()
  const dpr = await page.evaluate(() => devicePixelRatio)
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: v.width * dpr, maxHeight: v.height * dpr })
  // The first frames repeat whatever the compositor last held: settle, then start the clock.
  await page.waitForTimeout(500)
  const start = Date.now() / 1000
  await act(page)
  const end = Date.now() / 1000
  await cdp.send('Page.stopScreencast')
  // The scene as it stood at `start`, then every frame after it.
  const first = frames.findLastIndex((f) => f.t <= start)
  return { frames: frames.slice(Math.max(first, 0)), start, end }
}

/** Frames → MP4: each frame held until the next one, cropped like the still (`cut` in points
 *  of a `height`-point viewport), `width` wide. */
const encodeLoop = ({ frames, start, end }, out, { width, height, cut }) => {
  const dir = mkdtempSync(join(tmpdir(), 'kp-loop-'))
  try {
    let list = ''
    frames.forEach((f, i) => {
      writeFileSync(join(dir, `${i}.jpg`), f.jpeg)
      const from = Math.max(f.t, start)
      const to = i + 1 < frames.length ? frames[i + 1].t : end
      list += `file '${i}.jpg'\nduration ${Math.max(to - from, 0.001).toFixed(3)}\n`
    })
    list += `file '${frames.length - 1}.jpg'\n` // the concat demuxer drops the last duration without it
    writeFileSync(join(dir, 'list.txt'), list)
    execFileSync(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'),
      '-vf', `crop=iw:ih*${(height - cut.top - cut.bottom) / height}:0:ih*${cut.top / height},fps=30,scale=${width}:-2:flags=lanczos`,
      '-c:v', 'libx264', '-crf', LOOP_CRF, '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', out,
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const captureLoops = async (browser, theme) => {
  // Before the first act touches the demo: a missing ffmpeg found after it would leave the edit.
  execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' })
  console.log(`→ ${base} (loops, ${theme})`)
  for (const scene of loopScenes.filter((s) => wanted(s.name))) {
    const d = DEVICES[scene.device]
    const output = join(LOOPS_DIR, ...(theme === 'dark' ? ['dark'] : []), scene.device)
    mkdirSync(output, { recursive: true })
    const ctx = await browser.newContext({
      viewport: d.viewport,
      deviceScaleFactor: d.scale,
      isMobile: d.mobile,
      hasTouch: true,
      locale: 'de-CH',
      timezoneId: 'Europe/Zurich',
      colorScheme: theme,
    })
    await ctx.addCookies([prefsCookie(theme, 'map')])
    await ctx.addInitScript(() => {
      try { localStorage.setItem('kp.demo.welcomed', '1') } catch { /* private mode */ }
    })
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.warn('  ! page error:', String(e).slice(0, 120)))
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { ...d.insets, left: 0, right: 0 } })
    await openApp(page)
    await scene.prep(page)
    const take = await record(page, cdp, () => scene.act(page))
    for (let i = 0; i < (scene.undo ?? 0); i++) {
      await page.getByRole('button', { name: /^Rückgängig/ }).first().click()
      await page.waitForTimeout(600)
    }
    await ctx.close()
    const cut = { top: d.insets.top - d.keep.top, bottom: d.insets.bottom - d.keep.bottom }
    encodeLoop(take, join(output, `${scene.name}.mp4`), { width: d.width, height: d.viewport.height, cut })
    console.log(`  ✓ loops/${theme === 'dark' ? 'dark/' : ''}${scene.device}/${scene.name}.mp4  (${(take.end - take.start).toFixed(1)} s)`)
  }
}

const run = async () => {
  const names = (loopsOnly ? loopScenes : [...deviceShots, ...desktopShots]).map((s) => s.name)
  if (only && !only.some((n) => names.includes(n))) throw new Error(`--only matches no shot (${[...new Set(names)].join(', ')})`)
  // The Verlauf entry can't be undone: the second theme's take would show the first one's.
  if (loopsOnly && themes.length > 1 && wanted('verlauf')) throw new Error('verlauf loop: one --theme per «Demo reset»')
  const browser = await chromium.launch()
  try {
    if (variantsOnly) return await writeVariants(browser)
    if (loopsOnly) {
      for (const theme of themes) await captureLoops(browser, theme)
      return
    }
    if (!docsOnly) for (const theme of themes) await captureDevices(browser, theme)
    if (!requestedTheme || requestedTheme === 'light') await captureDesktop(browser)
  } finally {
    await browser.close()
  }
  console.log('Screenshots captured. Rebuild with: node site/build.mjs')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
